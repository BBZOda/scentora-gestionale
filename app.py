import base64
import binascii
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import sqlite3
from contextlib import closing
from io import BytesIO
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile
from datetime import date, datetime
from zoneinfo import ZoneInfo
from decimal import Decimal, InvalidOperation
from http.cookies import SimpleCookie
from pathlib import Path
from time import time
from threading import Lock
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.parse import urlencode
from urllib.error import HTTPError, URLError
from wsgiref.simple_server import make_server

ROOT = Path(__file__).resolve().parent
DEMO = os.getenv("SCENTORA_DEMO") == "1"
DB = os.getenv("SCENTORA_DB", str(ROOT / "scentora.sqlite"))
SESSION_SECONDS = 12 * 3600
PASSWORD_MIN = 5
SCHEMA_VERSION = 44
SCALE = 1_000_000
CENT = SCALE // 100
MAX_VALUE = 1_000_000_000 * SCALE
ASSETS = {"/": ("index.html", "text/html"), "/app.css": ("app.css", "text/css"),
          "/app.js": ("app.js", "text/javascript"),
          "/scentora-logo.png": ("scentora-logo.png", "image/png")}

SCHEMA = """
CREATE TABLE IF NOT EXISTS units (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, password TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('admin','operator')), active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions (
 token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS articles (
 id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
 unit INTEGER NOT NULL REFERENCES units(id), cost INTEGER NOT NULL CHECK(cost >= 0),
 stock INTEGER NOT NULL CHECK(stock >= 0));
CREATE TABLE IF NOT EXISTS perfumes (
 id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
 unit INTEGER NOT NULL REFERENCES units(id), price INTEGER NOT NULL CHECK(price >= 0),
 stock INTEGER NOT NULL DEFAULT 0 CHECK(stock >= 0));
CREATE TABLE IF NOT EXISTS recipes (
 perfume INTEGER NOT NULL REFERENCES perfumes(id), article INTEGER NOT NULL REFERENCES articles(id),
 amount INTEGER NOT NULL CHECK(amount > 0), PRIMARY KEY(perfume, article));
CREATE TABLE IF NOT EXISTS movements (
 id INTEGER PRIMARY KEY, perfume INTEGER NOT NULL REFERENCES perfumes(id),
 amount INTEGER NOT NULL, created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 actor TEXT NOT NULL, recipe TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS login_attempts (ip TEXT PRIMARY KEY, attempts INTEGER NOT NULL, since INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS contacts (
 id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('customer','supplier')),
 name TEXT NOT NULL, address TEXT NOT NULL, city TEXT NOT NULL,
 country TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS contact_movements (
 id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES contacts(id),
 occurred_on TEXT NOT NULL, description TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount > 0));
CREATE INDEX IF NOT EXISTS contact_movements_contact
 ON contact_movements(contact_id, occurred_on DESC, id DESC);
"""

ACCOUNTING_DETAILS_SCHEMA = """
CREATE TABLE accounting_details (
 movement_id INTEGER PRIMARY KEY REFERENCES contact_movements(id),
 perfume_id INTEGER REFERENCES perfumes(id), article_id INTEGER REFERENCES articles(id),
 unit TEXT, unit_cost INTEGER, quantity INTEGER, notes TEXT NOT NULL,
 request_key TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL,
 CHECK((article_id IS NULL AND unit IS NULL
        AND unit_cost IS NULL AND quantity IS NULL)
       OR (perfume_id IS NULL AND article_id IS NOT NULL AND unit IS NOT NULL
           AND unit_cost IS NOT NULL AND unit_cost > 0 AND quantity IS NOT NULL AND quantity > 0)));
"""


class Problem(Exception):
    def __init__(self, message, status="400 Bad Request"):
        super().__init__(message)
        self.status = status


def digest(password, salt=None):
    salt = salt or secrets.token_hex(16)
    value = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=32768, r=8, p=1, maxmem=64 << 20)
    return salt + ":" + value.hex()


def connect(path):
    db = sqlite3.connect(path, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def migrate_accounting(db):
    exists = db.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='accounting_details'").fetchone()
    if exists:
        db.execute("ALTER TABLE accounting_details RENAME TO accounting_details_previous")
    db.execute(ACCOUNTING_DETAILS_SCHEMA)
    if exists:
        columns = "movement_id,perfume_id,article_id,unit,unit_cost,quantity,notes,request_key,request_hash"
        db.execute(f"INSERT INTO accounting_details ({columns}) SELECT {columns} FROM accounting_details_previous")
        db.execute("DROP TABLE accounting_details_previous")


def migrate_schema(db):
    version = db.execute("PRAGMA user_version").fetchone()[0]
    if version >= SCHEMA_VERSION:
        return
    if version < 1:
        migrate_accounting(db)
    if version < 2:
        db.execute("ALTER TABLE articles ADD COLUMN scentora_perfume_id INTEGER REFERENCES perfumes(id)")
    if version < 3:
        db.execute("ALTER TABLE articles ADD COLUMN supplier_id INTEGER REFERENCES contacts(id)")
    if version < 4:
        db.execute("""CREATE TABLE articles_new (
                      id INTEGER PRIMARY KEY, code TEXT UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
                      unit INTEGER NOT NULL REFERENCES units(id), cost INTEGER NOT NULL CHECK(cost >= 0),
                      stock INTEGER NOT NULL CHECK(stock >= 0),
                      scentora_perfume_id INTEGER REFERENCES perfumes(id), supplier_id INTEGER REFERENCES contacts(id))""")
        columns = "id,code,name,unit,cost,stock,scentora_perfume_id,supplier_id"
        db.execute(f"INSERT INTO articles_new ({columns}) SELECT {columns} FROM articles")
        db.execute("DROP TABLE articles")
        db.execute("ALTER TABLE articles_new RENAME TO articles")
        if db.execute("PRAGMA foreign_key_check").fetchone():
            raise RuntimeError("Collegamenti non validi dopo la migrazione degli articoli.")
    if version < 5:
        db.execute("ALTER TABLE movements ADD COLUMN occurred_on TEXT")
    if version < 6:
        db.execute("ALTER TABLE movements ADD COLUMN kind TEXT NOT NULL DEFAULT 'load' CHECK(kind IN ('load','unload'))")
        db.execute("ALTER TABLE movements ADD COLUMN notes TEXT NOT NULL DEFAULT ''")
        db.execute("ALTER TABLE movements ADD COLUMN request_key TEXT")
        db.execute("CREATE UNIQUE INDEX movements_request_key ON movements(request_key)")
    if version < 7:
        db.execute("ALTER TABLE articles ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))")
    if version < 8:
        db.execute("ALTER TABLE accounting_details ADD COLUMN stock_applied INTEGER NOT NULL DEFAULT 0 CHECK(stock_applied IN (0,1))")
    if version < 9:
        db.execute("ALTER TABLE movements ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0 CHECK(cancelled IN (0,1))")
    if version < 10:
        db.execute("ALTER TABLE contacts ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))")
    if version < 11:
        db.execute("ALTER TABLE accounting_details ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0")
    if version < 12:
        db.execute("ALTER TABLE articles ADD COLUMN notes TEXT NOT NULL DEFAULT ''")
        db.execute("UPDATE articles SET notes='N.1' WHERE archived=0")
    if version < 13:
        db.execute("""UPDATE accounting_details SET notes='N.1'
                      WHERE article_id IS NOT NULL AND cancelled=0 AND trim(notes)=''""")
    if version < 14:
        db.execute("""CREATE TABLE purchase_documents (
            id INTEGER PRIMARY KEY, contact_id INTEGER NOT NULL REFERENCES contacts(id),
            number TEXT NOT NULL, number_key TEXT NOT NULL, occurred_on TEXT NOT NULL,
            UNIQUE(contact_id, number_key, occurred_on))""")
        db.execute("ALTER TABLE accounting_details ADD COLUMN document_id INTEGER REFERENCES purchase_documents(id)")
        db.execute("CREATE INDEX purchase_document_lines ON accounting_details(document_id)")
    if version < 15:
        db.execute("""INSERT OR IGNORE INTO purchase_documents(contact_id,number,number_key,occurred_on)
                      SELECT DISTINCT m.contact_id,'1','1',m.occurred_on
                      FROM accounting_details d JOIN contact_movements m ON m.id=d.movement_id
                      JOIN contacts c ON c.id=m.contact_id
                      WHERE c.kind='supplier' AND d.article_id IS NOT NULL AND d.cancelled=0
                        AND lower(trim(d.notes))='n.1'""")
        db.execute("""UPDATE accounting_details AS d
                      SET notes='', document_id=(
                          SELECT pd.id FROM contact_movements m JOIN purchase_documents pd
                          ON pd.contact_id=m.contact_id AND pd.occurred_on=m.occurred_on
                          WHERE m.id=d.movement_id AND pd.number_key='1')
                      WHERE d.article_id IS NOT NULL AND d.cancelled=0 AND lower(trim(d.notes))='n.1'
                        AND EXISTS (SELECT 1 FROM contact_movements m JOIN contacts c ON c.id=m.contact_id
                                    WHERE m.id=d.movement_id AND c.kind='supplier')""")
    if version < 16:
        db.execute("""CREATE TABLE equipment (
            id INTEGER PRIMARY KEY, occurred_on TEXT NOT NULL, description TEXT NOT NULL,
            amount INTEGER NOT NULL CHECK(amount >= 0),
            supplier_id INTEGER NOT NULL REFERENCES contacts(id), notes TEXT NOT NULL)""")
    if version < 17:
        db.execute("CREATE TABLE equipment_batches (request_key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL)")
    if version < 18:
        db.execute("""CREATE TABLE cost_scenarios (
            id INTEGER PRIMARY KEY, perfume_id INTEGER NOT NULL REFERENCES perfumes(id),
            name TEXT NOT NULL, name_key TEXT NOT NULL, price INTEGER NOT NULL, extras TEXT NOT NULL,
            UNIQUE(perfume_id,name_key))""")
        db.execute("""CREATE TABLE article_history (
            id INTEGER PRIMARY KEY, article_id INTEGER NOT NULL REFERENCES articles(id),
            day TEXT NOT NULL, action TEXT NOT NULL DEFAULT 'Aggiornamento giacenza', delta INTEGER,
            balance INTEGER, document TEXT)""")
        db.execute("CREATE INDEX article_history_lookup ON article_history(article_id,id)")
        db.execute("""INSERT INTO article_history(article_id,day,action,delta,document)
                      SELECT d.article_id,m.occurred_on,'Acquisto storico',d.quantity,p.number
                      FROM accounting_details d JOIN contact_movements m ON m.id=d.movement_id
                      LEFT JOIN purchase_documents p ON p.id=d.document_id
                      WHERE d.article_id IS NOT NULL AND d.stock_applied=1 AND d.cancelled=0""")
        db.execute("""INSERT INTO article_history(article_id,day,action,delta)
                      SELECT json_extract(line.value,'$.id'),COALESCE(m.occurred_on,date(m.created)),
                             'Produzione storica',-json_extract(line.value,'$.required')
                      FROM movements m JOIN json_each(m.recipe) line
                      JOIN articles a ON a.id=json_extract(line.value,'$.id')
                      WHERE m.kind='load' AND m.cancelled=0
                        AND json_extract(line.value,'$.required') IS NOT NULL""")
        db.execute("""INSERT INTO article_history(article_id,day,action,balance)
                      SELECT id,date('now'),'Giacenza all’attivazione dello storico',stock FROM articles""")
        db.execute("""CREATE TRIGGER article_history_update AFTER UPDATE OF stock ON articles
                      WHEN NEW.stock != OLD.stock BEGIN
                        INSERT INTO article_history(article_id,day,delta,balance)
                        VALUES(NEW.id,date('now'),NEW.stock-OLD.stock,NEW.stock);
                      END""")
        db.execute("""CREATE TRIGGER article_history_insert AFTER INSERT ON articles
                      WHEN NEW.stock != 0 BEGIN
                        INSERT INTO article_history(article_id,day,action,delta,balance)
                        VALUES(NEW.id,date('now'),'Giacenza iniziale',NEW.stock,NEW.stock);
                      END""")
    if version < 19:
        db.execute("""CREATE TABLE perfume_photos (
            perfume_id INTEGER PRIMARY KEY REFERENCES perfumes(id), jpeg BLOB NOT NULL)""")
    if version < 20:
        db.execute("""CREATE TABLE ecommerce_customers (
            id INTEGER PRIMARY KEY, source_customer_id TEXT UNIQUE,
            name TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '')""")
        db.execute("""CREATE TABLE ecommerce_orders (
            id INTEGER PRIMARY KEY, source_order_id TEXT NOT NULL UNIQUE, number TEXT NOT NULL,
            occurred_on TEXT NOT NULL, customer_id INTEGER REFERENCES ecommerce_customers(id),
            currency TEXT NOT NULL, payment_status TEXT NOT NULL,
            total INTEGER NOT NULL CHECK(total >= 0), paid INTEGER CHECK(paid >= 0),
            refunded INTEGER CHECK(refunded >= 0), shipping INTEGER CHECK(shipping >= 0),
            taxes INTEGER CHECK(taxes >= 0), discount INTEGER CHECK(discount >= 0))""")
        db.execute("""CREATE TABLE ecommerce_order_lines (
            id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES ecommerce_orders(id) ON DELETE CASCADE,
            perfume_id INTEGER REFERENCES perfumes(id), sku TEXT NOT NULL DEFAULT '',
            name TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity > 0),
            unit_price INTEGER NOT NULL CHECK(unit_price >= 0), total INTEGER CHECK(total >= 0))""")
        db.execute("CREATE INDEX ecommerce_orders_customer ON ecommerce_orders(customer_id)")
        db.execute("CREATE INDEX ecommerce_lines_order ON ecommerce_order_lines(order_id)")
    if version < 21:
        db.execute("ALTER TABLE articles ADD COLUMN vat_rate INTEGER NOT NULL DEFAULT 0 CHECK(vat_rate BETWEEN 0 AND 10000)")
        db.execute("ALTER TABLE equipment ADD COLUMN vat_rate INTEGER NOT NULL DEFAULT 0 CHECK(vat_rate BETWEEN 0 AND 10000)")
        db.execute("UPDATE contact_movements SET description='Apporto Soci' WHERE description='Incasso generico' AND contact_id IN (SELECT id FROM contacts WHERE kind='customer')")
    if version < 22:
        db.execute("CREATE TABLE vat_codes (id INTEGER PRIMARY KEY, rate INTEGER NOT NULL CHECK(rate BETWEEN 0 AND 10000), archived INTEGER NOT NULL DEFAULT 0)")
        db.execute("CREATE UNIQUE INDEX vat_codes_active_rate ON vat_codes(rate) WHERE archived=0")
        db.execute("INSERT INTO vat_codes(rate) VALUES (2200),(0)")
        db.execute("INSERT INTO vat_codes(rate) SELECT vat_rate FROM articles UNION SELECT vat_rate FROM equipment EXCEPT SELECT rate FROM vat_codes")
    if version < 23:
        db.execute("CREATE TABLE perfume_cards (perfume_id INTEGER PRIMARY KEY REFERENCES perfumes(id), contents TEXT NOT NULL)")
    if version < 24:
        db.execute("ALTER TABLE movements ADD COLUMN description TEXT NOT NULL DEFAULT ''")
    if version < 25:
        db.execute("ALTER TABLE contacts ADD COLUMN is_client INTEGER NOT NULL DEFAULT 0 CHECK(is_client IN (0,1))")
    if version < 26:
        db.execute("""CREATE TABLE private_cash (
            id INTEGER PRIMARY KEY, occurred_on TEXT NOT NULL,
            kind TEXT NOT NULL CHECK(kind IN ('sale','withdrawal')),
            client_id INTEGER REFERENCES contacts(id),
            amount INTEGER NOT NULL CHECK(amount > 0),
            notes TEXT NOT NULL DEFAULT '', request_key TEXT UNIQUE,
            cancelled INTEGER NOT NULL DEFAULT 0 CHECK(cancelled IN (0,1)),
            CHECK((kind='sale' AND client_id IS NOT NULL) OR (kind='withdrawal' AND client_id IS NULL)))""")
    if version < 27:
        db.execute("ALTER TABLE private_cash ADD COLUMN perfume_id INTEGER REFERENCES perfumes(id)")
    if version < 28:
        db.execute("ALTER TABLE private_cash ADD COLUMN direction TEXT NOT NULL DEFAULT 'out' CHECK(direction IN ('in','out'))")
        db.execute("ALTER TABLE private_cash ADD COLUMN description TEXT NOT NULL DEFAULT ''")
        db.execute("UPDATE private_cash SET direction='in' WHERE kind='sale'")
        db.execute("UPDATE private_cash SET description='Prelievo' WHERE kind='withdrawal'")
    if version < 29:
        db.execute("""CREATE TABLE sponsored_notes (
            id INTEGER PRIMARY KEY, occurred_on TEXT NOT NULL, subject TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
            archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)))""")
    if version < 30:
        db.execute("CREATE TABLE production_batches (request_key TEXT PRIMARY KEY, payload TEXT NOT NULL)")
    if version < 31:
        for table, constraint in (("contact_movements", "amount > 0"), ("accounting_details", "unit_cost > 0")):
            schema = db.execute("SELECT sql FROM sqlite_schema WHERE type='table' AND name=?", (table,)).fetchone()[0]
            indexes = [row[0] for row in db.execute("SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name=? AND sql IS NOT NULL", (table,))]
            replacement = schema.replace(table, table + "_zero", 1).replace(constraint, constraint.replace("> 0", ">= 0"))
            db.execute(replacement)
            db.execute(f"INSERT INTO {table}_zero SELECT * FROM {table}")
            db.execute(f"DROP TABLE {table}")
            db.execute(f"ALTER TABLE {table}_zero RENAME TO {table}")
            for statement in indexes:
                db.execute(statement)
    if version < 32:
        db.execute("ALTER TABLE movements ADD COLUMN return_components INTEGER NOT NULL DEFAULT 0 CHECK(return_components IN (0,1))")
    if version < 33:
        db.execute("CREATE TABLE private_sale_batches (request_key TEXT PRIMARY KEY, payload TEXT NOT NULL)")
    if version < 34:
        db.execute("ALTER TABLE private_cash ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1 CHECK(quantity > 0)")
        db.execute("ALTER TABLE private_cash ADD COLUMN unit_amount INTEGER NOT NULL DEFAULT 0 CHECK(unit_amount >= 0)")
        db.execute("UPDATE private_cash SET unit_amount=amount")
    if version < 35:
        db.execute("""CREATE TABLE market_records (
            id INTEGER PRIMARY KEY, occurred_on TEXT NOT NULL, supplier_id INTEGER NOT NULL REFERENCES contacts(id),
            fragrance_ml INTEGER NOT NULL CHECK(fragrance_ml>=0), fragrance_100 INTEGER NOT NULL CHECK(fragrance_100>=0),
            box_cost INTEGER NOT NULL CHECK(box_cost>=0), label_cost INTEGER NOT NULL CHECK(label_cost>=0),
            bottle_cost INTEGER NOT NULL CHECK(bottle_cost>=0), filling_cost INTEGER NOT NULL CHECK(filling_cost>=0),
            seal_cost INTEGER NOT NULL CHECK(seal_cost>=0), archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)))""")
        db.execute("""CREATE TABLE market_documents (
            record_id INTEGER PRIMARY KEY REFERENCES market_records(id), filename TEXT NOT NULL, contents BLOB NOT NULL)""")
    if version < 36:
        db.execute("ALTER TABLE market_records ADD COLUMN notes TEXT NOT NULL DEFAULT ''")
        db.execute("""CREATE TABLE market_documents_new (
            id INTEGER PRIMARY KEY, record_id INTEGER NOT NULL REFERENCES market_records(id),
            filename TEXT NOT NULL, contents BLOB NOT NULL)""")
        db.execute("INSERT INTO market_documents_new(record_id,filename,contents) SELECT record_id,filename,contents FROM market_documents")
        db.execute("DROP TABLE market_documents")
        db.execute("ALTER TABLE market_documents_new RENAME TO market_documents")
        db.execute("CREATE INDEX market_document_record ON market_documents(record_id)")
    if version < 37:
        db.execute("""CREATE TABLE balance_movements (
            id INTEGER PRIMARY KEY, direction TEXT NOT NULL CHECK(direction IN ('in','out')),
            occurred_on TEXT NOT NULL, description TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
            request_key TEXT UNIQUE, archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)))""")
    if version < 38:
        for column in ("address","city","zip","province","country","source_store"):
            db.execute(f"ALTER TABLE ecommerce_customers ADD COLUMN {column} TEXT NOT NULL DEFAULT ''")
        for column in ("fulfillment_status","cancelled_at","source_store","updated_at"):
            db.execute(f"ALTER TABLE ecommerce_orders ADD COLUMN {column} TEXT NOT NULL DEFAULT ''")
        db.execute("ALTER TABLE ecommerce_orders ADD COLUMN test INTEGER NOT NULL DEFAULT 0")
        db.execute("ALTER TABLE ecommerce_orders ADD COLUMN subtotal INTEGER NOT NULL DEFAULT 0")
        db.execute("ALTER TABLE ecommerce_order_lines ADD COLUMN source_line_id TEXT NOT NULL DEFAULT ''")
        db.execute("ALTER TABLE ecommerce_order_lines ADD COLUMN current_quantity INTEGER NOT NULL DEFAULT 0")
        db.execute("UPDATE ecommerce_order_lines SET current_quantity=quantity")
        db.execute("CREATE TABLE shopify_import_batches (batch TEXT PRIMARY KEY,customers INTEGER NOT NULL,orders INTEGER NOT NULL,lines INTEGER NOT NULL)")
    if version < 39:
        db.execute("ALTER TABLE balance_movements ADD COLUMN shopify_order TEXT NOT NULL DEFAULT ''")
    if version < 40:
        db.execute("ALTER TABLE balance_movements ADD COLUMN ecommerce_order_id INTEGER REFERENCES ecommerce_orders(id)")
        db.execute("CREATE UNIQUE INDEX balance_ecommerce_order ON balance_movements(ecommerce_order_id) WHERE archived=0 AND ecommerce_order_id IS NOT NULL")
    if version < 41:
        db.execute("CREATE TABLE shopify_sync_state (shop TEXT PRIMARY KEY, completed_at TEXT NOT NULL)")
    if version < 42:
        db.execute("ALTER TABLE balance_movements ADD COLUMN private_sale_id INTEGER REFERENCES private_cash(id)")
        db.execute("CREATE UNIQUE INDEX balance_private_sale ON balance_movements(private_sale_id) WHERE private_sale_id IS NOT NULL")
    if version < 43:
        db.execute("ALTER TABLE balance_movements ADD COLUMN contribution_id INTEGER REFERENCES contact_movements(id)")
        db.execute("CREATE UNIQUE INDEX balance_contribution ON balance_movements(contribution_id) WHERE contribution_id IS NOT NULL")
    if version < 44:
        db.execute("ALTER TABLE ecommerce_orders ADD COLUMN local_payment_status TEXT CHECK(local_payment_status IN ('PAID','PENDING'))")
        db.execute("ALTER TABLE ecommerce_orders ADD COLUMN local_fulfillment_status TEXT CHECK(local_fulfillment_status IN ('FULFILLED','UNFULFILLED'))")
        db.execute("ALTER TABLE ecommerce_orders ADD COLUMN local_revision INTEGER NOT NULL DEFAULT 0")
    db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")


def upgrade_schema(db):
    if db.execute("PRAGMA user_version").fetchone()[0] >= SCHEMA_VERSION:
        return
    db.execute("PRAGMA foreign_keys = OFF")
    try:
        with db:
            db.execute("BEGIN IMMEDIATE")
            migrate_schema(db)
    finally:
        db.execute("PRAGMA foreign_keys = ON")


def initialize(path, demo=False):
    with closing(connect(path)) as db, db:
        db.executescript(SCHEMA)
        upgrade_schema(db)
        db.execute("BEGIN IMMEDIATE")
        db.executemany("INSERT OR IGNORE INTO units(name) VALUES (?)", [("ml.",), ("pz.",), ("l.",)])
        if db.execute("SELECT 1 FROM users LIMIT 1").fetchone():
            return
        if demo:
            db.execute("INSERT INTO users(name,password,role) VALUES ('Admin demo','','admin')")
            db.executemany("INSERT INTO articles(code,name,unit,cost,stock) VALUES (?,?,?,?,?)", [
                ("ESS-01", "Essenza ambrata", 1, 230000, 800*SCALE),
                ("FL-50", "Flacone vetro 50 ml", 2, 1800000, 24*SCALE),
                ("PK-50", "Confezione crema 50 ml", 2, 850000, 24*SCALE),
            ])
            db.execute("INSERT INTO perfumes(name,unit,price) VALUES ('Accordo Ambrato',2,29900000)")
            db.executemany("INSERT INTO recipes VALUES (1,?,?)", [(1, 50*SCALE), (2, SCALE), (3, SCALE)])
            return
        name = os.getenv("SCENTORA_ADMIN", "admin")
        password = os.getenv("SCENTORA_ADMIN_PASSWORD", "")
        if not PASSWORD_MIN <= len(password) <= 256:
            raise RuntimeError(f"Configurare SCENTORA_ADMIN_PASSWORD con {PASSWORD_MIN}–256 caratteri.")
        db.execute("INSERT INTO users(name,password,role) VALUES (?,?,'admin')", (name, digest(password)))


def field(data, key, limit=120):
    value = data.get(key)
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > limit:
        raise Problem(f"Compila il campo «{key}» (massimo {limit} caratteri).")
    return value.strip()


def amount(value, positive=False):
    try:
        decimal = Decimal(str(value).replace(",", "."))
        if not decimal.is_finite() or decimal < 0 or decimal > Decimal(MAX_VALUE) / SCALE:
            raise ValueError()
        scaled = decimal * SCALE
        if scaled != scaled.to_integral_value() or (positive and not scaled):
            raise ValueError()
        return int(scaled)
    except (InvalidOperation, ValueError):
        raise Problem("Inserisci un numero valido con al massimo 6 cifre decimali.")


def integer(value):
    if type(value) is not int or not 0 < value < 2**53:
        raise Problem("Seleziona una voce valida.")
    return value


def rows(db, query, params=()):
    return [dict(row) for row in db.execute(query, params)]


def get_row(db, query, params):
    row = db.execute(query, params).fetchone()
    if row is None:
        raise Problem("La voce selezionata non è più disponibile.", "404 Not Found")
    return row


def check_unit(db, unit, value):
    name = get_row(db, "SELECT name FROM units WHERE id=?", (unit,))["name"]
    if name.casefold() == "pz." and value % SCALE:
        raise Problem("Per i pezzi inserisci una quantità intera.")


def replace_record(db, table, record_id, fields):
    if record_id is None:
        columns = ",".join(fields)
        placeholders = ",".join("?" for _ in fields)
        return db.execute(f"INSERT INTO {table} ({columns}) VALUES ({placeholders})",
                          tuple(fields.values())).lastrowid
    record_id = integer(record_id)
    assignments = ",".join(f"{key}=?" for key in fields)
    updated = db.execute(f"UPDATE {table} SET {assignments} WHERE id=?",
                         (*fields.values(), record_id))
    if not updated.rowcount:
        raise Problem("La voce selezionata non è più disponibile.", "404 Not Found")
    return record_id


def login(db, data, ip):
    now = int(time())
    db.execute("DELETE FROM login_attempts WHERE since <= ?", (now - 900,))
    attempts = db.execute("SELECT attempts FROM login_attempts WHERE ip=?", (ip,)).fetchone()
    if attempts and attempts["attempts"] >= 10:
        return {"error": "Troppi tentativi. Riprova tra 15 minuti."}, "429 Too Many Requests", None
    username = field(data, "utente")
    password = data.get("password")
    if not isinstance(password, str) or len(password) > 256:
        raise Problem("Credenziali non valide.")
    user = db.execute("SELECT * FROM users WHERE name=? AND active=1", (username,)).fetchone()
    stored = user["password"] if user else "0"*32 + ":" + "0"*128
    if not hmac.compare_digest(digest(password, stored.split(":")[0]), stored) or not user:
        db.execute("""INSERT INTO login_attempts VALUES (?,1,?)
                      ON CONFLICT(ip) DO UPDATE SET attempts=attempts+1""", (ip, now))
        return {"error": "Utente o password non validi."}, "401 Unauthorized", None
    db.execute("DELETE FROM login_attempts WHERE ip=?", (ip,))
    db.execute("DELETE FROM sessions WHERE expires <= ?", (now,))
    token = secrets.token_hex(32)
    db.execute("INSERT INTO sessions VALUES (?,?,?)", (token, user["id"], now + SESSION_SECONDS))
    return {"ok": True}, "200 OK", token


EQUIVALENCES = json.loads(os.getenv("SCENTORA_EQUIVALENCES", "[]"))
# Include the new catalog correspondence alongside configured equivalences.
if not any(str(item.get("code", "")).strip().upper() == "N71" for item in EQUIVALENCES):
    EQUIVALENCES.append({"code": "N71", "description": "DARK VANILLA - MONTALE", "name": "Black Vanilla"})
EQUIVALENCES.sort(key=lambda item: item.get("name", "").casefold())


def production_movements(db):
    movements = rows(db, """SELECT m.id,m.perfume,p.name,m.amount,m.created,m.actor,m.occurred_on,
                                  m.kind,m.notes,m.description,m.recipe,m.return_components
                           FROM movements m JOIN perfumes p ON p.id=m.perfume
                           WHERE m.cancelled=0 ORDER BY m.id DESC LIMIT 100""")
    for movement in movements:
        if movement["kind"] == "load" or movement["return_components"]:
            recipe = json.loads(movement["recipe"])
            numerator = sum(line["cost"] * line["required"] for line in recipe)
            divisor = SCALE
        else:
            recipe = rows(db, """SELECT a.cost,r.amount FROM recipes r JOIN articles a ON a.id=r.article
                                 WHERE r.perfume=?""", (movement["perfume"],))
            numerator = sum(line["cost"] * line["amount"] for line in recipe) * movement["amount"]
            divisor = SCALE * SCALE
        movement["cost_value"] = ((numerator + divisor * CENT // 2) // (divisor * CENT)) * CENT
        del movement["recipe"]
    return movements


def ecommerce_order_state(db):
    orders = rows(db, """SELECT o.*,c.name AS customer_name,c.email AS customer_email,
                        (SELECT b.id FROM balance_movements b WHERE b.ecommerce_order_id=o.id AND b.archived=0) AS balance_movement_id
                        FROM ecommerce_orders o LEFT JOIN ecommerce_customers c ON c.id=o.customer_id
                        ORDER BY o.occurred_on DESC,o.id DESC""")
    for order in orders:
        order["payment_status"] = order["local_payment_status"] or order["payment_status"]
        order["fulfillment_status"] = order["local_fulfillment_status"] or order["fulfillment_status"]
    return orders


def save_ecommerce_status(db, data):
    order_id = integer(data.get("id"))
    order = get_row(db, "SELECT * FROM ecommerce_orders WHERE id=?", (order_id,))
    if order["cancelled_at"] or order["test"]:
        raise Problem("Non è possibile modificare gli stati di un ordine annullato o di prova.")
    revision = data.get("revision")
    if type(revision) is not int or revision != order["local_revision"]:
        raise Problem("L’ordine è stato modificato. Riapri la scheda prima di salvare.", "409 Conflict")
    payment, fulfillment = data.get("payment_status"), data.get("fulfillment_status")
    current_payment = order["local_payment_status"] or order["payment_status"]
    current_fulfillment = order["local_fulfillment_status"] or order["fulfillment_status"]
    if payment not in ("PAID", "PENDING", current_payment) or fulfillment not in ("FULFILLED", "UNFULFILLED", current_fulfillment):
        raise Problem("Seleziona stati di pagamento ed evasione validi.")
    # Keep untouched Shopify states untouched; explicit local changes survive synchronization.
    db.execute("""UPDATE ecommerce_orders SET local_payment_status=?,local_fulfillment_status=?,local_revision=local_revision+1
                  WHERE id=?""", (payment if payment != current_payment else order["local_payment_status"],
                                   fulfillment if fulfillment != current_fulfillment else order["local_fulfillment_status"], order_id))


def state(db, user):
    return {
        "user": dict(user),
        "demo": DEMO,
        "shopify_sync": {"configured": shopify_configured(), "last_sync": shopify_last_sync(db)},
        "articles": rows(db, "SELECT * FROM articles WHERE archived=0 ORDER BY name COLLATE NOCASE"),
        "equivalents": EQUIVALENCES,
        "vat_codes": rows(db, "SELECT id,rate,printf('%g%%',rate/100.0) AS name FROM vat_codes WHERE archived=0 ORDER BY rate DESC"),
        "units": rows(db, "SELECT * FROM units ORDER BY name COLLATE NOCASE"),
        "perfume_cards": rows(db, "SELECT perfume_id,contents FROM perfume_cards"),
        "perfumes": rows(db, "SELECT p.*,EXISTS(SELECT 1 FROM perfume_photos f WHERE f.perfume_id=p.id) AS has_photo FROM perfumes p ORDER BY p.name COLLATE NOCASE"),
        "recipes": rows(db, "SELECT * FROM recipes ORDER BY perfume,article"),
        "customers": rows(db, "SELECT * FROM contacts WHERE kind='customer' AND is_client=0 AND archived=0 ORDER BY name COLLATE NOCASE,id"),
        "clients": rows(db, "SELECT id,name,address,city,country,phone,archived,'client' AS kind FROM contacts WHERE kind='customer' AND is_client=1 AND archived=0 ORDER BY name COLLATE NOCASE,id"),
        "private-sales": rows(db, """SELECT m.*,c.name AS name,p.name AS perfume_name FROM private_cash m JOIN contacts c ON c.id=m.client_id LEFT JOIN perfumes p ON p.id=m.perfume_id
            WHERE m.kind='sale' AND m.cancelled=0 ORDER BY m.occurred_on DESC,m.id DESC"""),
        "cash": rows(db, """SELECT m.*,COALESCE(c.name,'Prelievo') AS name,
            SUM(CASE WHEN m.direction='in' THEN m.amount ELSE -m.amount END)
            OVER (ORDER BY m.occurred_on,m.id ROWS UNBOUNDED PRECEDING) AS balance
            FROM private_cash m LEFT JOIN contacts c ON c.id=m.client_id
            WHERE m.cancelled=0 ORDER BY m.occurred_on DESC,m.id DESC"""),
        "cash_balance": db.execute("SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount ELSE -amount END),0) FROM private_cash WHERE cancelled=0").fetchone()[0],
        "balance": rows(db, """SELECT *,SUM(CASE WHEN direction='in' THEN amount ELSE -amount END)
                                OVER (ORDER BY occurred_on,id ROWS UNBOUNDED PRECEDING) AS balance
                                FROM balance_movements WHERE archived=0 ORDER BY occurred_on DESC,id DESC"""),
        "balance_total": db.execute("SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount ELSE -amount END),0) FROM balance_movements WHERE archived=0").fetchone()[0],
        "market": market_state(db),
        "sponsored-notes": rows(db, "SELECT * FROM sponsored_notes WHERE archived=0 ORDER BY occurred_on DESC,id DESC"),
        "suppliers": rows(db, "SELECT * FROM contacts WHERE kind='supplier' AND archived=0 ORDER BY name COLLATE NOCASE,id"),
        "accounting": rows(db, """SELECT m.id,m.occurred_on,m.description,m.amount,m.contact_id,c.name AS contact,
                                  c.kind,d.perfume_id,d.article_id,d.unit,d.unit_cost,d.quantity,d.notes,d.document_id,pd.number AS document_number
                                  FROM accounting_details d JOIN contact_movements m ON m.id=d.movement_id
                                  JOIN contacts c ON c.id=m.contact_id
                                  LEFT JOIN purchase_documents pd ON pd.id=d.document_id
                                  WHERE d.cancelled=0 ORDER BY m.occurred_on DESC,m.id DESC"""),
        "scenarios": rows(db, "SELECT id,perfume_id,name,price,extras FROM cost_scenarios ORDER BY name_key"),
        "ecommerce-customers": rows(db, "SELECT * FROM ecommerce_customers ORDER BY name COLLATE NOCASE,id"),
        "ecommerce-sales": ecommerce_order_state(db),
        "ecommerce-lines": rows(db, "SELECT * FROM ecommerce_order_lines ORDER BY order_id,id"),
        "equipment": rows(db, """SELECT e.*,c.name AS contact FROM equipment e
                                 JOIN contacts c ON c.id=e.supplier_id
                                 ORDER BY e.occurred_on DESC,e.id DESC"""),
        "documents": rows(db, """SELECT pd.id,pd.number AS document_number,pd.occurred_on,c.name AS contact
                                 FROM purchase_documents pd JOIN contacts c ON c.id=pd.contact_id
                                 WHERE EXISTS (SELECT 1 FROM accounting_details
                                               WHERE document_id=pd.id AND cancelled=0)
                                 ORDER BY pd.occurred_on DESC,c.name COLLATE NOCASE,pd.number_key"""),
        "movements": production_movements(db),
        "users": rows(db, "SELECT id,name,role,active FROM users ORDER BY name COLLATE NOCASE")
        if user["role"] == "admin" else [],
    }


def save_article(db, data):
    unit = integer(data.get("unit"))
    stock = amount(data.get("stock") or 0)
    check_unit(db, unit, stock)
    if data.get("id") is not None:
        article_id = integer(data["id"])
        article = get_row(db, "SELECT unit,stock FROM articles WHERE id=? AND archived=0", (article_id,))
        if article["unit"] != unit and (article["stock"] or db.execute(
                "SELECT 1 FROM recipes WHERE article=?", (article_id,)).fetchone()):
            raise Problem("L’unità è già utilizzata. Crea un nuovo articolo per usare un’altra unità.")
        stock = article["stock"]
    code = data.get("codice")
    if code is not None and (not isinstance(code, str) or len(code.strip()) > 40):
        raise Problem("Il codice accetta al massimo 40 caratteri.")
    code = (code or "").strip() or None
    fields = {
        "code": code, "name": field(data, "descrizione"),
        "unit": unit, "cost": amount(data.get("cost") or 0), "stock": stock,
        **({"vat_rate": selected_vat_rate(db, data, "articles")} if "vat_rate" in data else {}),
    }
    if "notes" in data:
        notes = data["notes"]
        if not isinstance(notes, str) or len(notes) > 1000:
            raise Problem("Le note possono contenere al massimo 1.000 caratteri.")
        fields["notes"] = notes.strip()
    if "scentora_perfume_id" in data:
        perfume_id = data["scentora_perfume_id"]
        if perfume_id is not None:
            perfume_id = integer(perfume_id)
            get_row(db, "SELECT id FROM perfumes WHERE id=?", (perfume_id,))
        fields["scentora_perfume_id"] = perfume_id
    if "supplier_id" in data:
        supplier_id = data["supplier_id"]
        if supplier_id is not None:
            supplier_id = integer(supplier_id)
            get_row(db, "SELECT id FROM contacts WHERE id=? AND kind='supplier' AND archived=0", (supplier_id,))
        fields["supplier_id"] = supplier_id
    replace_record(db, "articles", data.get("id"), fields)


def delete_article(db, data):
    article_id = integer(data.get("id"))
    article = get_row(db, "SELECT archived FROM articles WHERE id=?", (article_id,))
    if article["archived"]:
        return
    perfumes = rows(db, """SELECT p.name FROM recipes r JOIN perfumes p ON p.id=r.perfume
                            WHERE r.article=? ORDER BY p.name""", (article_id,))
    if perfumes:
        names = ", ".join(item["name"] for item in perfumes)
        raise Problem(f"Rimuovi prima l’articolo dalle distinte base di: {names}.", "409 Conflict")
    db.execute("UPDATE articles SET archived=1 WHERE id=?", (article_id,))


def adjust_stock(db, data):
    article_id = integer(data.get("id"))
    article = get_row(db, "SELECT * FROM articles WHERE id=? AND archived=0", (article_id,))
    quantity = amount(data.get("amount"), positive=True)
    if data.get("direction") not in {"in", "out"}:
        raise Problem("Seleziona carico o scarico.")
    check_unit(db, article["unit"], quantity)
    new_stock = article["stock"] + (quantity if data["direction"] == "in" else -quantity)
    if not 0 <= new_stock <= MAX_VALUE:
        raise Problem("La quantità supera la giacenza disponibile o il limite consentito.")
    db.execute("UPDATE articles SET stock=? WHERE id=?", (new_stock, article_id))


def save_perfume(db, data):
    unit = integer(data.get("unit"))
    get_row(db, "SELECT id FROM units WHERE id=?", (unit,))
    if data.get("id") is not None:
        perfume_id = integer(data["id"])
        old = get_row(db, "SELECT unit FROM perfumes WHERE id=?", (perfume_id,))
        if old["unit"] != unit and db.execute("SELECT 1 FROM movements WHERE perfume=?", (perfume_id,)).fetchone():
            raise Problem("L’unità di un profumo già prodotto non può essere modificata.")
    recipe = data.get("recipe")
    if not isinstance(recipe, list) or not 1 <= len(recipe) <= 100:
        raise Problem("Aggiungi almeno un articolo alla distinta base (massimo 100).")
    lines = {}
    for line in recipe:
        if not isinstance(line, dict):
            raise Problem("Controlla le righe della distinta base.")
        article_id = integer(line.get("article"))
        article = get_row(db, "SELECT unit FROM articles WHERE id=? AND archived=0", (article_id,))
        quantity = amount(line.get("amount"), positive=True)
        check_unit(db, article["unit"], quantity)
        if article_id in lines:
            raise Problem("Ogni articolo può comparire una sola volta nella distinta base.")
        lines[article_id] = quantity
    perfume_id = replace_record(db, "perfumes", data.get("id"), {
        "name": field(data, "profumo"), "unit": unit, "price": amount(data.get("price") or 0),
    })
    db.execute("DELETE FROM recipes WHERE perfume=?", (perfume_id,))
    db.executemany("INSERT INTO recipes VALUES (?,?,?)",
                   ((perfume_id, article, qty) for article, qty in lines.items()))


def movement_date(value):
    try:
        if date.fromisoformat(value).isoformat() == value:
            return value
    except (TypeError, ValueError):
        pass
    raise Problem("Inserisci una data valida.")


def movement_description(data):
    description = data.get("description", "")
    if not isinstance(description, str) or len(description) > 200:
        raise Problem("La descrizione può contenere al massimo 200 caratteri.")
    return description.strip()


def produce(db, data, user):
    description = movement_description(data)
    day = movement_date(data["data"]) if "data" in data else None
    perfume_id = integer(data.get("id"))
    perfume = get_row(db, "SELECT * FROM perfumes WHERE id=?", (perfume_id,))
    quantity = amount(data.get("amount"), positive=True)
    check_unit(db, perfume["unit"], quantity)
    if perfume["stock"] + quantity > MAX_VALUE:
        raise Problem("La giacenza risultante supera il limite consentito.")
    recipe = rows(db, """SELECT a.id,a.name,a.code,a.stock,a.cost,u.name AS unit,r.amount
                         FROM recipes r JOIN articles a ON a.id=r.article
                         JOIN units u ON u.id=a.unit WHERE r.perfume=?""", (perfume_id,))
    if not recipe:
        raise Problem("Completa la distinta base prima di caricare il profumo.")
    for line in recipe:
        required, remainder = divmod(line["amount"] * quantity, SCALE)
        if remainder or (line["unit"].casefold() == "pz." and required % SCALE):
            raise Problem(f"Quantità incompatibile con l’unità o la precisione di {line['name']}.")
        if required > line["stock"]:
            label = f"{line['name']} ({line['code']})" if line["code"] else line["name"]
            raise Problem(f"Giacenza insufficiente per {label}.")
        line["required"] = required
    db.executemany("UPDATE articles SET stock=stock-? WHERE id=?",
                   ((line["required"], line["id"]) for line in recipe))
    db.execute("UPDATE perfumes SET stock=stock+? WHERE id=?", (quantity, perfume_id))
    db.execute("INSERT INTO movements(perfume,amount,actor,recipe,occurred_on,description) VALUES (?,?,?,?,?,?)",
               (perfume_id, quantity, user["name"], json.dumps(recipe), day, description))


def simulate_production_list(db, data):
    lines = data.get("lines")
    if not isinstance(lines, list) or not 1 <= len(lines) <= 50:
        raise Problem("Inserisci da 1 a 50 righe di carico.")
    required_articles = {}
    perfume_totals = {}
    problems = []
    for index, line in enumerate(lines, 1):
        if not isinstance(line, dict):
            raise Problem(f"Riga {index}: dati non validi.")
        pid = integer(line.get("perfume"))
        quantity = amount(line.get("amount"), positive=True)
        perfume = get_row(db, "SELECT name,unit,stock FROM perfumes WHERE id=?", (pid,))
        check_unit(db, perfume["unit"], quantity)
        perfume_totals[pid] = perfume_totals.get(pid, 0) + quantity
        if perfume["stock"] + perfume_totals[pid] > MAX_VALUE:
            problems.append(f"Riga {index}: la giacenza risultante di {perfume['name']} supera il limite consentito.")
        recipe = rows(db, """SELECT a.id,a.code,a.name,a.stock,r.amount,u.name AS unit
                             FROM recipes r JOIN articles a ON a.id=r.article
                             JOIN units u ON u.id=a.unit WHERE r.perfume=?""", (pid,))
        if not recipe:
            problems.append(f"Riga {index}: completa la distinta base di {perfume['name']}.")
        for article in recipe:
            required, remainder = divmod(article["amount"] * quantity, SCALE)
            if remainder or (article["unit"].casefold() == "pz." and required % SCALE):
                problems.append(f"Riga {index}: quantità incompatibile con l’unità o la precisione di {article['name']}.")
            entry = required_articles.setdefault(article["id"], {**article, "required": 0})
            entry["required"] += required
    result = []
    for entry in required_articles.values():
        entry["missing"] = max(0, entry["required"] - entry["stock"])
        del entry["amount"]
        result.append(entry)
    result.sort(key=lambda entry: (not entry["missing"], entry["name"].casefold()))
    return {"possible": not problems and not any(entry["missing"] for entry in result),
            "articles": result, "problems": problems}


def produce_list(db, data, user):
    day = movement_date(data.get("data"))
    description = movement_description(data)
    notes = data.get("note", "")
    if not isinstance(notes, str) or len(notes) > 1000:
        raise Problem("Le note possono contenere al massimo 1.000 caratteri.")
    lines = data.get("lines")
    if not isinstance(lines, list) or not 1 <= len(lines) <= 50:
        raise Problem("Inserisci da 1 a 50 righe di carico.")
    key = data.get("request_key")
    if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9-]{36}", key):
        raise Problem("Riapri la maschera per registrare il carico a lista.")
    normalized = []
    for index, line in enumerate(lines, 1):
        if not isinstance(line, dict):
            raise Problem(f"Riga {index}: dati non validi.")
        normalized.append({"id": integer(line.get("perfume")), "amount": amount(line.get("amount"), positive=True)})
    payload = json.dumps([day, description, notes.strip(), normalized], sort_keys=True)
    previous = db.execute("SELECT payload FROM production_batches WHERE request_key=?", (key,)).fetchone()
    if previous:
        if previous["payload"] != payload:
            raise Problem("La lista è già stata registrata. Riapri la maschera per un nuovo carico.", "409 Conflict")
        return
    db.execute("SAVEPOINT production_list")
    try:
        for index, line in enumerate(normalized, 1):
            try:
                produce(db, {"id": line["id"], "amount": str(Decimal(line["amount"]) / SCALE),
                             "data": day, "description": description}, user)
                db.execute("UPDATE movements SET notes=? WHERE id=last_insert_rowid()", (notes.strip(),))
            except Problem as error:
                raise Problem(f"Riga {index}: {error}")
        db.execute("INSERT INTO production_batches VALUES (?,?)", (key, payload))
        db.execute("RELEASE production_list")
    except Exception:
        db.execute("ROLLBACK TO production_list")
        db.execute("RELEASE production_list")
        raise


def change_movement_quantity(db, movement, quantity):
    perfume = get_row(db, "SELECT stock,unit FROM perfumes WHERE id=?", (movement["perfume"],))
    if quantity:
        check_unit(db, perfume["unit"], quantity)
    delta = quantity - movement["amount"]
    load = movement["kind"] == "load"
    new_stock = perfume["stock"] + (delta if load else -delta)
    if not 0 <= new_stock <= MAX_VALUE:
        raise Problem("La correzione supera la giacenza del profumo o il limite consentito.", "409 Conflict")
    recipe = json.loads(movement["recipe"])
    if (load or movement["return_components"]) and delta:
        for line in recipe:
            article = get_row(db, """SELECT a.stock,a.archived,u.name AS unit FROM articles a
                                     JOIN units u ON u.id=a.unit WHERE a.id=?""", (line["id"],))
            if article["archived"] or article["unit"] != line["unit"]:
                raise Problem(f"Impossibile aggiornare {line['name']}: articolo eliminato o unità cambiata.",
                              "409 Conflict")
            required, remainder = divmod(line["amount"] * quantity, SCALE) if quantity else (0, 0)
            if remainder or (line["unit"].casefold() == "pz." and required % SCALE):
                raise Problem(f"Quantità incompatibile con l’unità o la precisione di {line['name']}.")
            stock = article["stock"] + (line["required"] - required) * (1 if load else -1)
            if not 0 <= stock <= MAX_VALUE:
                raise Problem(f"La correzione supera la giacenza o il limite consentito per {line['name']}.",
                              "409 Conflict")
            db.execute("UPDATE articles SET stock=? WHERE id=?", (stock, line["id"]))
            line["required"] = required
    db.execute("UPDATE perfumes SET stock=? WHERE id=?", (new_stock, movement["perfume"]))
    return json.dumps(recipe)


def cancel_movement(db, data):
    movement = get_row(db, "SELECT * FROM movements WHERE id=?", (integer(data.get("id")),))
    if movement["cancelled"]:
        return
    change_movement_quantity(db, movement, 0)
    db.execute("UPDATE movements SET cancelled=1 WHERE id=?", (movement["id"],))


def edit_movement(db, data):
    description = movement_description(data)
    movement = get_row(db, "SELECT * FROM movements WHERE id=?", (integer(data.get("id")),))
    if movement["cancelled"]:
        raise Problem("Il movimento è già stato eliminato.", "409 Conflict")
    day = movement_date(data.get("data"))
    quantity = amount(data.get("amount"), positive=True)
    notes = data.get("note", "")
    if not isinstance(notes, str) or len(notes) > 1000:
        raise Problem("Le note possono contenere al massimo 1.000 caratteri.")
    recipe = change_movement_quantity(db, movement, quantity)
    db.execute("UPDATE movements SET amount=?,recipe=?,occurred_on=?,notes=?,description=? WHERE id=?",
               (quantity, recipe, day, notes.strip(), description, movement["id"]))


def unload_perfume(db, data, user):
    description = movement_description(data)
    perfume_id = integer(data.get("id"))
    day = movement_date(data.get("data"))
    quantity = amount(data.get("amount"), positive=True)
    restore = data.get("return_components", False)
    if type(restore) is not bool:
        raise Problem("Opzione rientro distinta non valida.")
    notes = data.get("note", "")
    if not isinstance(notes, str) or len(notes) > 1000:
        raise Problem("Le note possono contenere al massimo 1.000 caratteri.")
    notes = notes.strip()
    key = data.get("request_key")
    if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9-]{36}", key):
        raise Problem("Riapri la maschera per registrare lo scarico.")
    previous = db.execute("""SELECT perfume,amount,occurred_on,notes,description,return_components FROM movements
                             WHERE request_key=?""", (key,)).fetchone()
    if previous:
        if tuple(previous) != (perfume_id, quantity, day, notes, description, int(restore)):
            raise Problem("Lo scarico è già stato registrato. Riapri la maschera per inserirne un altro.",
                          "409 Conflict")
        return
    perfume = get_row(db, "SELECT * FROM perfumes WHERE id=?", (perfume_id,))
    check_unit(db, perfume["unit"], quantity)
    if quantity > perfume["stock"]:
        raise Problem(f"Giacenza insufficiente per {perfume['name']}.")
    recipe = []
    if restore:
        recipe = rows(db, """SELECT a.id,a.name,a.code,a.stock,a.cost,a.archived,u.name AS unit,r.amount
                             FROM recipes r JOIN articles a ON a.id=r.article
                             JOIN units u ON u.id=a.unit WHERE r.perfume=?""", (perfume_id,))
        if not recipe:
            raise Problem("Completa la distinta base prima di ricaricare i componenti.")
        for line in recipe:
            required, remainder = divmod(line["amount"] * quantity, SCALE)
            if line["archived"]:
                raise Problem(f"Impossibile ricaricare {line['name']}: articolo eliminato.")
            if remainder or (line["unit"].casefold() == "pz." and required % SCALE):
                raise Problem(f"Quantità incompatibile con l’unità o la precisione di {line['name']}.")
            if line["stock"] + required > MAX_VALUE:
                raise Problem(f"La giacenza risultante di {line['name']} supera il limite consentito.")
            line["required"] = required
        db.executemany("UPDATE articles SET stock=stock+? WHERE id=?",
                       ((line["required"], line["id"]) for line in recipe))
    db.execute("UPDATE perfumes SET stock=stock-? WHERE id=?", (quantity, perfume_id))
    db.execute("""INSERT INTO movements(perfume,amount,actor,recipe,occurred_on,kind,notes,request_key,description,return_components)
                  VALUES (?,?,?,?,?,'unload',?,?,?,?)""",
               (perfume_id, quantity, user["name"], json.dumps(recipe), day, notes, key, description, int(restore)))



def unload_list(db, data, user):
    day = movement_date(data.get("data"))
    description = movement_description(data)
    notes = data.get("note", "")
    if not isinstance(notes, str) or len(notes) > 1000:
        raise Problem("Le note possono contenere al massimo 1.000 caratteri.")
    lines = data.get("lines")
    if not isinstance(lines, list) or not 1 <= len(lines) <= 50:
        raise Problem("Inserisci da 1 a 50 righe di scarico.")
    key = data.get("request_key")
    if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9-]{36}", key):
        raise Problem("Riapri la maschera per registrare lo scarico a lista.")
    normalized = []
    for index, line in enumerate(lines, 1):
        if not isinstance(line, dict):
            raise Problem(f"Riga {index}: dati non validi.")
        normalized.append({"id": integer(line.get("perfume")), "amount": amount(line.get("amount"), positive=True)})
    restore = data.get("return_components", False)
    if type(restore) is not bool:
        raise Problem("Opzione rientro distinta non valida.")
    batch_key = "unload:" + key
    payload = json.dumps([day, description, notes.strip(), normalized, restore], sort_keys=True)
    previous = db.execute("SELECT payload FROM production_batches WHERE request_key=?", (batch_key,)).fetchone()
    if previous:
        if previous["payload"] != payload:
            raise Problem("La lista è già stata registrata. Riapri la maschera per un nuovo scarico.", "409 Conflict")
        return
    db.execute("SAVEPOINT unload_list")
    try:
        for index, line in enumerate(normalized, 1):
            try:
                row_key = hashlib.sha256(f"{batch_key}:{index}".encode()).hexdigest()[:36]
                unload_perfume(db, {"id": line["id"], "amount": str(Decimal(line["amount"]) / SCALE),
                                   "data": day, "description": description, "note": notes.strip(),
                                   "request_key": row_key, "return_components": restore}, user)
            except Problem as error:
                raise Problem(f"Riga {index}: {error}", error.status) from error
        db.execute("INSERT INTO production_batches VALUES (?,?)", (batch_key, payload))
        db.execute("RELEASE unload_list")
    except Exception:
        db.execute("ROLLBACK TO unload_list")
        db.execute("RELEASE unload_list")
        raise


def private_sale_values(data):
    unit_amount = amount(data.get("amount"), positive=True)
    if unit_amount % CENT:
        raise Problem("Inserisci il prezzo unitario con al massimo due decimali.")
    scaled_quantity = amount(data.get("quantity", "1"), positive=True)
    if scaled_quantity % SCALE:
        raise Problem("Inserisci una quantità intera maggiore di zero.")
    quantity = scaled_quantity // SCALE
    total = unit_amount * quantity
    if total > MAX_VALUE:
        raise Problem("Il totale della vendita supera il limite consentito.")
    return unit_amount, quantity, total


def save_private_cash(db, data, kind):
    record_id = data.get("id")
    previous = None
    if record_id is not None:
        previous = get_row(db, "SELECT * FROM private_cash WHERE id=? AND cancelled=0 AND kind=?", (integer(record_id), kind))
    day = movement_date(data.get("data"))
    value = amount(data.get("amount"), positive=True)
    if value % CENT:
        raise Problem("Inserisci un importo con al massimo due decimali.")
    notes = data.get("notes", "")
    if not isinstance(notes, str) or len(notes) > 1000:
        raise Problem("Le note possono contenere al massimo 1.000 caratteri.")
    unit_amount, quantity = value, 1
    if kind == "sale":
        unit_amount, quantity, value = private_sale_values(data)
    client_id = integer(data.get("client_id")) if kind == "sale" else None
    if client_id is not None and (previous is None or previous["client_id"] != client_id):
        get_row(db, "SELECT id FROM contacts WHERE id=? AND is_client=1 AND archived=0", (client_id,))
    perfume_id = data.get("perfume_id") if kind == "sale" else None
    if perfume_id not in (None, ""):
        perfume_id = integer(perfume_id)
        get_row(db, "SELECT id FROM perfumes WHERE id=?", (perfume_id,))
    else:
        perfume_id = None
    direction = "in" if kind == "sale" else data.get("direction", "out")
    if direction not in ("in", "out"):
        raise Problem("Seleziona Entrata o Uscita.")
    description = data.get("description", "")
    if not isinstance(description, str) or len(description) > 200:
        raise Problem("La descrizione può contenere al massimo 200 caratteri.")
    fields = {"occurred_on":day, "kind":kind, "client_id":client_id, "perfume_id":perfume_id, "amount":value, "quantity":quantity, "unit_amount":unit_amount, "notes":notes.strip(), "direction":direction, "description":description.strip()}
    if record_id is None:
        key = data.get("request_key")
        if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9-]{36}", key):
            raise Problem("Riapri la maschera per registrare il movimento.")
        existing = db.execute("SELECT * FROM private_cash WHERE request_key=?", (key,)).fetchone()
        if existing:
            if existing["cancelled"] or any(existing[k] != v for k,v in fields.items()):
                raise Problem("Il movimento è già stato registrato.", "409 Conflict")
            return
        fields["request_key"] = key
    saved_id = replace_record(db, "private_cash", record_id, fields)
    if kind == "sale":
        sync_private_sale_balance(db, saved_id)


def sync_private_sale_balance(db, sale_id):
    sale = get_row(db, """SELECT s.*,c.name AS client_name FROM private_cash s
                          JOIN contacts c ON c.id=s.client_id WHERE s.id=? AND s.kind='sale'""", (sale_id,))
    previous = db.execute("SELECT id FROM balance_movements WHERE private_sale_id=?", (sale_id,)).fetchone()
    fields = {"direction":"in", "occurred_on":sale["occurred_on"],
              "description":sale["client_name"], "amount":sale["amount"],
              "private_sale_id":sale_id, "archived":sale["cancelled"], "shopify_order":""}
    replace_record(db, "balance_movements", previous["id"] if previous else None, fields)


def save_private_sale_list(db, data):
    key = data.get("request_key")
    if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9-]{36}", key):
        raise Problem("Riapri la maschera per registrare la vendita a lista.")
    lines = data.get("lines")
    if not isinstance(lines, list) or not 1 <= len(lines) <= 50:
        raise Problem("Inserisci da 1 a 50 righe di vendita.")
    day = movement_date(data.get("data"))
    client_id = integer(data.get("client_id"))
    notes = data.get("notes", "")
    if not isinstance(notes, str) or len(notes) > 1000:
        raise Problem("Le note possono contenere al massimo 1.000 caratteri.")
    normalized = []
    for index, line in enumerate(lines, 1):
        if not isinstance(line, dict):
            raise Problem(f"Riga {index}: dati non validi.")
        pid = integer(line.get("perfume_id"))
        value = amount(line.get("amount"), positive=True)
        if value % CENT:
            raise Problem(f"Riga {index}: inserisci l’importo con al massimo due decimali.")
        unit_amount, quantity, total = private_sale_values(line)
        normalized.append({"perfume_id": pid, "amount": str(Decimal(unit_amount) / SCALE), "quantity": str(quantity)})
    payload = json.dumps([day, client_id, notes.strip(), normalized], sort_keys=True)
    previous = db.execute("SELECT payload FROM private_sale_batches WHERE request_key=?", (key,)).fetchone()
    if previous:
        if previous["payload"] != payload:
            raise Problem("La lista è già stata registrata. Riapri la maschera per una nuova vendita.", "409 Conflict")
        return
    db.execute("SAVEPOINT private_sale_list")
    try:
        for index, line in enumerate(normalized, 1):
            row_key = hashlib.sha256(f"private-sale-list:{key}:{index}".encode()).hexdigest()[:36]
            try:
                save_private_cash(db, {"request_key": row_key, "data": day, "client_id": client_id,
                                      "notes": notes.strip(), **line}, "sale")
            except Problem as error:
                raise Problem(f"Riga {index}: {error}", error.status) from error
        db.execute("INSERT INTO private_sale_batches VALUES (?,?)", (key,payload))
        db.execute("RELEASE private_sale_list")
    except Exception:
        db.execute("ROLLBACK TO private_sale_list")
        db.execute("RELEASE private_sale_list")
        raise


def delete_private_cash(db, data):
    record_id = integer(data.get("id"))
    get_row(db, "SELECT id FROM private_cash WHERE id=?", (record_id,))
    db.execute("UPDATE private_cash SET cancelled=1 WHERE id=?", (record_id,))
    db.execute("UPDATE balance_movements SET archived=1 WHERE private_sale_id=?", (record_id,))


def pass_ecommerce_to_balance(db, data):
    order_id = integer(data.get("id"))
    previous = db.execute("SELECT id FROM balance_movements WHERE ecommerce_order_id=? AND archived=0", (order_id,)).fetchone()
    if previous:
        return
    order = get_row(db, """SELECT o.*,c.name AS customer_name,c.email AS customer_email
                            FROM ecommerce_orders o LEFT JOIN ecommerce_customers c ON c.id=o.customer_id WHERE o.id=?""", (order_id,))
    if order["cancelled_at"] or order["test"] or order["total"] <= 0:
        raise Problem("Questo ordine è annullato, di prova o senza importo e non può essere passato al Bilancio.")
    if order["currency"] != "EUR":
        raise Problem("Il Bilancio accetta soltanto importi in euro.")
    matching = rows(db, "SELECT id,direction,amount FROM balance_movements WHERE archived=0 AND trim(shopify_order,' #')=?", (order["number"].strip(" #"),))
    if matching:
        if len(matching) != 1 or matching[0]["direction"] != "in" or matching[0]["amount"] != order["total"]:
            raise Problem("Esiste già un movimento Bilancio con questo numero ordine. Verifica gli importi prima di procedere.", "409 Conflict")
        db.execute("UPDATE balance_movements SET ecommerce_order_id=? WHERE id=?", (order_id,matching[0]["id"]))
        return
    description = order["customer_name"] or order["customer_email"] or "Cliente Shopify"
    replace_record(db, "balance_movements", None, {
        "direction":"in", "occurred_on":order["occurred_on"], "description":description,
        "amount":order["total"], "shopify_order":order["number"], "ecommerce_order_id":order_id})


def save_balance_movement(db, data):
    record_id = data.get("id")
    if record_id is not None:
        get_row(db, "SELECT id FROM balance_movements WHERE id=? AND archived=0", (integer(record_id),))
        linked = db.execute("SELECT private_sale_id FROM balance_movements WHERE id=?", (integer(record_id),)).fetchone()
        if linked["private_sale_id"] is not None:
            raise Problem("Modifica questo movimento dalla vendita privata collegata.")
    direction = data.get("direction")
    if direction not in ("in", "out"):
        raise Problem("Seleziona Entrata o Uscita.")
    value = amount(data.get("amount"), positive=True)
    if value % CENT:
        raise Problem("Inserisci un importo con al massimo due decimali.")
    shopify_order = data.get("shopify_order", "")
    if not isinstance(shopify_order, str) or len(shopify_order.strip()) > 80:
        raise Problem("Il campo N.ORD-SHOPI accetta al massimo 80 caratteri.")
    fields = {"direction": direction, "occurred_on": movement_date(data.get("data")),
              "description": field(data, "description", 500), "amount": value, "shopify_order": shopify_order.strip()}
    if record_id is None:
        key = data.get("request_key")
        if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9-]{36}", key):
            raise Problem("Riapri la maschera per registrare il movimento.")
        previous = db.execute("SELECT * FROM balance_movements WHERE request_key=?", (key,)).fetchone()
        if previous:
            if previous["archived"] or any(previous[k] != v for k,v in fields.items()):
                raise Problem("Il movimento è già stato registrato. Riapri la maschera.", "409 Conflict")
            return
        fields["request_key"] = key
    replace_record(db, "balance_movements", record_id, fields)


def delete_balance_movement(db, data):
    record_id = integer(data.get("id"))
    get_row(db, "SELECT id FROM balance_movements WHERE id=?", (record_id,))
    linked = db.execute("SELECT private_sale_id FROM balance_movements WHERE id=?", (record_id,)).fetchone()
    if linked["private_sale_id"] is not None:
        raise Problem("Elimina questo movimento dalla vendita privata collegata.")
    db.execute("UPDATE balance_movements SET archived=1 WHERE id=?", (record_id,))


def market_state(db):
    records = rows(db, """SELECT m.*,c.name FROM market_records m JOIN contacts c ON c.id=m.supplier_id
                         WHERE m.archived=0 ORDER BY m.occurred_on DESC,m.id DESC""")
    documents = {}
    for document in rows(db, """SELECT d.id,d.record_id,d.filename FROM market_documents d
                                JOIN market_records m ON m.id=d.record_id WHERE m.archived=0 ORDER BY d.id"""):
        documents.setdefault(document["record_id"], []).append({"id":document["id"], "name":document["filename"]})
    for record in records:
        record["documents"] = documents.get(record["id"], [])
        record["document_name"] = " · ".join(doc["name"] for doc in record["documents"])
    return records


def save_market_record(db, data):
    record_id = data.get("id")
    previous = None
    if record_id is not None:
        previous = get_row(db, "SELECT * FROM market_records WHERE id=? AND archived=0", (integer(record_id),))
    supplier_id = integer(data.get("supplier_id"))
    if previous is None or previous["supplier_id"] != supplier_id:
        get_row(db, "SELECT id FROM contacts WHERE id=? AND kind='supplier' AND archived=0", (supplier_id,))
    fields = {"occurred_on": movement_date(data.get("data")), "supplier_id": supplier_id}
    for key in ("fragrance_ml", "box_cost", "label_cost", "bottle_cost", "filling_cost", "seal_cost"):
        fields[key] = amount(data.get(key) or 0)
    fields["fragrance_100"] = amount(data["fragrance_100"]) if data.get("fragrance_100") not in (None, "") else fields["fragrance_ml"] * 100
    if fields["fragrance_100"] > MAX_VALUE:
        raise Problem("Il costo fragranza per 100 ml supera il limite consentito.")
    notes = data.get("notes", previous["notes"] if previous else "")
    if not isinstance(notes, str) or len(notes) > 5000:
        raise Problem("Le note possono contenere al massimo 5.000 caratteri.")
    fields["notes"] = notes.strip()
    existing = rows(db, "SELECT id FROM market_documents WHERE record_id=?", (record_id,)) if record_id else []
    existing_ids = {row["id"] for row in existing}
    remove = data.get("remove_documents", [])
    if not isinstance(remove, list) or len(remove) > 7:
        raise Problem("Elenco documenti da rimuovere non valido.")
    remove_ids = {integer(value) for value in remove}
    if not remove_ids.issubset(existing_ids):
        raise Problem("Uno dei documenti non appartiene alla scheda.")
    documents = data.get("documents", [])
    if not isinstance(documents, list):
        raise Problem("Elenco PDF non valido.")
    if "document_data" in data:
        documents = [{"name":data.get("document_name"), "data":data["document_data"]}]
        remove_ids.update(sorted(existing_ids)[:1])
    if data.get("remove_document") is True:
        remove_ids.update(existing_ids)
    if len(existing_ids - remove_ids) + len(documents) > 7:
        raise Problem("Puoi allegare al massimo 7 PDF per scheda. Rimuovi un allegato prima di aggiungerne altri.")
    prepared = []
    for doc in documents:
        if not isinstance(doc, dict):
            raise Problem("Documento non valido.")
        name, encoded = doc.get("name"), doc.get("data")
        if not isinstance(name, str) or not name.strip() or len(name) > 200 or not name.lower().endswith(".pdf"):
            raise Problem("Seleziona un PDF con un nome di massimo 200 caratteri.")
        try:
            if not isinstance(encoded, str) or len(encoded) > 14_000_000:
                raise ValueError()
            contents = base64.b64decode(encoded, validate=True)
            if not 0 < len(contents) <= 10 * 1024 * 1024 or not contents.startswith(b"%PDF-") or b"%%EOF" not in contents[-2048:]:
                raise ValueError()
        except (ValueError, binascii.Error):
            raise Problem("Documento non valido: ogni PDF deve essere di massimo 10 MB.")
        prepared.append((name.strip(),contents))
    record_id = replace_record(db, "market_records", record_id, fields)
    db.executemany("DELETE FROM market_documents WHERE id=? AND record_id=?", ((doc_id,record_id) for doc_id in remove_ids))
    db.executemany("INSERT INTO market_documents(record_id,filename,contents) VALUES (?,?,?)",
                   ((record_id,name,contents) for name,contents in prepared))


def delete_market_record(db, data):
    record_id = integer(data.get("id"))
    get_row(db, "SELECT id FROM market_records WHERE id=?", (record_id,))
    db.execute("UPDATE market_records SET archived=1 WHERE id=?", (record_id,))
    db.execute("DELETE FROM market_documents WHERE record_id=?", (record_id,))


def save_sponsored_note(db, data):
    record_id = data.get("id")
    if record_id is not None:
        get_row(db, "SELECT id FROM sponsored_notes WHERE id=? AND archived=0", (integer(record_id),))
    fields = {"occurred_on": movement_date(data.get("data")), "subject": field(data, "subject", 200)}
    for key in ("description", "notes"):
        value = data.get(key, "")
        if not isinstance(value, str) or len(value) > 5000:
            raise Problem("Descrizione e note possono contenere al massimo 5.000 caratteri.")
        fields[key] = value.strip()
    replace_record(db, "sponsored_notes", record_id, fields)


def delete_sponsored_note(db, data):
    record_id = integer(data.get("id"))
    get_row(db, "SELECT id FROM sponsored_notes WHERE id=?", (record_id,))
    db.execute("UPDATE sponsored_notes SET archived=1 WHERE id=?", (record_id,))


def save_contact(db, data):
    kind = data.get("kind")
    is_client = kind == "client"
    if is_client:
        kind = "customer"
    if kind not in ("customer", "supplier"):
        raise Problem("Seleziona un tipo di anagrafica valido.")
    contact_id = data.get("id")
    if contact_id is not None:
        get_row(db, "SELECT id FROM contacts WHERE id=? AND kind=? AND archived=0", (integer(contact_id), kind))
    fields = {"kind": kind, "is_client": int(is_client), "name": field(data, "nome")}
    for key, label, limit in (("address", "indirizzo", 200), ("city", "città", 100),
                              ("phone", "telefono", 48), ("country", "nazione", 100)):
        value = data.get(label, "")
        if not isinstance(value, str) or len(value.strip()) > limit:
            raise Problem(f"Il campo «{label}» accetta al massimo {limit} caratteri.")
        fields[key] = value.strip()
    if kind == "customer":
        fields["country"] = ""
    replace_record(db, "contacts", contact_id, fields)


def selected_vat_rate(db, data, table):
    rate = vat_rate(data)
    if db.execute("SELECT 1 FROM vat_codes WHERE rate=? AND archived=0", (rate,)).fetchone():
        return rate
    if data.get("id") is not None:
        previous = get_row(db, f"SELECT vat_rate FROM {table} WHERE id=?", (integer(data["id"]),))
        if previous["vat_rate"] == rate:
            return rate
    raise Problem("Seleziona un codice IVA presente nell’elenco.")


def save_vat_code(db, data):
    record_id = data.get("id")
    if record_id is not None:
        get_row(db, "SELECT id FROM vat_codes WHERE id=? AND archived=0", (integer(record_id),))
    rate = vat_rate(data)
    if db.execute("SELECT 1 FROM vat_codes WHERE rate=? AND archived=0 AND id!=?", (rate, record_id or 0)).fetchone():
        raise Problem("Questo codice IVA è già presente.")
    replace_record(db, "vat_codes", record_id, {"rate": rate})


def vat_rate(data):
    value = amount(data.get("vat_rate") or 0)
    if value > 100 * SCALE or value % (SCALE // 100):
        raise Problem("Inserisci un’IVA tra 0 e 100, con al massimo due decimali.")
    return value // (SCALE // 100)


def save_equipment(db, data):
    record_id = data.get("id")
    supplier_id = integer(data.get("supplier_id"))
    previous = None if record_id is None else get_row(
        db, "SELECT supplier_id FROM equipment WHERE id=?", (integer(record_id),))
    if previous is None or previous["supplier_id"] != supplier_id:
        get_row(db, "SELECT id FROM contacts WHERE id=? AND kind='supplier' AND archived=0", (supplier_id,))
    price = amount(data.get("amount"))
    if price % CENT:
        raise Problem("Inserisci un importo con al massimo due decimali.")
    notes = data.get("notes", "")
    if not isinstance(notes, str) or len(notes) > 1000:
        raise Problem("Le note possono contenere al massimo 1.000 caratteri.")
    replace_record(db, "equipment", record_id, {
        "occurred_on": movement_date(data.get("data")), "description": field(data, "description", 200),
        "amount": price, "supplier_id": supplier_id, "notes": notes.strip(),
        **({"vat_rate": selected_vat_rate(db, data, "equipment")} if "vat_rate" in data else {}),
    })


def save_equipment_list(db, data):
    key = data.get("request_key")
    if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9-]{36}", key):
        raise Problem("Riapri la maschera per registrare la lista.")
    lines = data.get("lines")
    if not isinstance(lines, list) or not 1 <= len(lines) <= 50:
        raise Problem("Inserisci da 1 a 50 attrezzi.")
    fingerprint = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
    previous = db.execute("SELECT fingerprint FROM equipment_batches WHERE request_key=?", (key,)).fetchone()
    if previous:
        if previous["fingerprint"] != fingerprint:
            raise Problem("La lista è già stata registrata. Riapri la maschera.", "409 Conflict")
        return
    for index, line in enumerate(lines, 1):
        if not isinstance(line, dict):
            raise Problem(f"Riga {index} non valida.")
        try:
            save_equipment(db, {
                "data": data.get("data"), "supplier_id": data.get("supplier_id"),
                "description": line.get("description"), "amount": line.get("amount"),
                "notes": line.get("notes", ""),
            })
        except Problem as error:
            raise Problem(f"Riga {index} · {error}", error.status) from error
    db.execute("INSERT INTO equipment_batches VALUES (?,?)", (key,fingerprint))


def delete_contact(db, data):
    contact_id = integer(data.get("id"))
    contact = get_row(db, "SELECT kind,archived FROM contacts WHERE id=?", (contact_id,))
    if contact["archived"]:
        return
    if contact["kind"] == "supplier" and db.execute(
        "SELECT 1 FROM articles WHERE supplier_id=? AND archived=0 LIMIT 1", (contact_id,)
    ).fetchone():
        raise Problem("Prima di eliminare il fornitore, rimuovilo o sostituiscilo negli articoli di base collegati.",
                      "409 Conflict")
    db.execute("UPDATE contacts SET archived=1 WHERE id=?", (contact_id,))


def purchase_for_change(db, data):
    return get_row(db, """SELECT d.*,m.contact_id FROM accounting_details d
                       JOIN contact_movements m ON m.id=d.movement_id
                       JOIN contacts c ON c.id=m.contact_id
                       WHERE d.movement_id=? AND d.article_id IS NOT NULL AND c.kind='supplier'""",
                   (integer(data.get("id")),))


def change_purchase_stock(db, article_id, delta):
    if delta == 0:
        return
    changed = db.execute("""UPDATE articles SET stock=stock+?
                             WHERE id=? AND stock+? BETWEEN 0 AND ?""",
                         (delta, article_id, delta, MAX_VALUE))
    if changed.rowcount != 1:
        raise Problem("La modifica supera la giacenza disponibile o il limite consentito.", "409 Conflict")


def cancel_purchase(db, data):
    old = purchase_for_change(db, data)
    if old["cancelled"]:
        return
    if old["stock_applied"]:
        change_purchase_stock(db, old["article_id"], -old["quantity"])
    db.execute("UPDATE accounting_details SET cancelled=1 WHERE movement_id=?", (old["movement_id"],))


def purchase_document(db, data, contact_id, day, reuse=False):
    number = data.get("document_number", "")
    if not isinstance(number, str) or len(number) > 80:
        raise Problem("Il numero documento può contenere al massimo 80 caratteri.")
    number = number.strip()
    if not number:
        return None
    key = (contact_id, number.casefold(), day)
    existing = db.execute("""SELECT pd.id, EXISTS(SELECT 1 FROM accounting_details d
                               WHERE d.document_id=pd.id AND d.cancelled=0) AS in_use
                             FROM purchase_documents pd WHERE contact_id=? AND number_key=? AND occurred_on=?""",
                          key).fetchone()
    if existing:
        if existing["in_use"] and not reuse:
            raise Problem("Documento già registrato per questo fornitore e questa data.", "409 Conflict")
        return existing["id"]
    return db.execute("INSERT INTO purchase_documents(contact_id,number,number_key,occurred_on) VALUES (?,?,?,?)",
                      (contact_id, number, key[1], day)).lastrowid


def record_accounting(db, data, kind, old=None, reuse_document=False):
    key = data.get("request_key")
    if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9-]{36}", key):
        raise Problem("Riapri la maschera per registrare il movimento.")
    fingerprint = hashlib.sha256(json.dumps([kind, data], sort_keys=True).encode()).hexdigest()
    previous = db.execute("SELECT request_hash FROM accounting_details WHERE request_key=?", (key,)).fetchone()
    if previous:
        if previous["request_hash"] != fingerprint:
            raise Problem("Il movimento è già stato registrato. Chiudi e riapri la maschera per inserirne un altro.",
                          "409 Conflict")
        return
    if old is not None and old["cancelled"]:
        raise Problem("L’acquisto è già stato eliminato.", "409 Conflict")
    day = movement_date(data.get("data"))
    notes = data.get("note", "")
    if not isinstance(notes, str) or len(notes) > 1000:
        raise Problem("Le note possono contenere al massimo 1.000 caratteri.")
    contact_id = integer(data.get("contact"))
    if old is None or contact_id != old["contact_id"]:
        get_row(db, "SELECT id FROM contacts WHERE id=? AND kind=? AND archived=0", (contact_id, kind))
    perfume_id = article_id = unit = unit_cost = quantity = document_id = None
    if kind == "customer":
        description = field(data, "description", 500)
        total = amount(data.get("amount"), positive=True)
        if total % CENT:
            raise Problem("Inserisci un importo con al massimo due decimali.")
    else:
        article_id = integer(data.get("article"))
        same_article = old is not None and article_id == old["article_id"]
        article = get_row(db, """SELECT a.code,a.name,a.cost,a.unit,u.name AS unit_name FROM articles a
                                 JOIN units u ON u.id=a.unit WHERE a.id=? AND (a.archived=0 OR ?)""",
                          (article_id, same_article))
        description = f"{article['code']} · {article['name']}" if article["code"] else article["name"]
        unit = old["unit"] if same_article else article["unit_name"]
        unit_cost = old["unit_cost"] if same_article else article["cost"]
        if "purchase_cost" in data:
            unit_cost = amount(data["purchase_cost"])
            if not same_article and integer(data.get("unit")) != article["unit"]:
                raise Problem("L’unità è cambiata. Aggiorna la pagina e riprova.", "409 Conflict")
        else:
            if not same_article and (amount(data.get("unit_cost")) != unit_cost or integer(data.get("unit")) != article["unit"]):
                raise Problem("Costo o unità sono cambiati. Aggiorna la pagina e riprova.", "409 Conflict")
        quantity = amount(data.get("quantity"), positive=True)
        check_unit(db, article["unit"], quantity)
        total = ((unit_cost * quantity + SCALE * CENT // 2) // (SCALE * CENT)) * CENT
        if not 0 <= total <= MAX_VALUE or (unit_cost > 0 and total == 0):
            raise Problem("Il totale deve rientrare nel limite consentito ed essere almeno 0,01 € per acquisti a pagamento.")
        if old is not None and "document_number" not in data:
            existing = db.execute("SELECT number FROM purchase_documents WHERE id=?", (old["document_id"],)).fetchone()
            document_data = {"document_number": existing["number"] if existing else ""}
        else:
            document_data = data
        document_id = purchase_document(db, document_data, contact_id, day, reuse_document or old is not None)
        if old is None:
            adjust_stock(db, {"id": article_id, "amount": data["quantity"], "direction": "in"})
        else:
            stock_applied = old["stock_applied"]
            if stock_applied and same_article:
                change_purchase_stock(db, article_id, quantity - old["quantity"])
            elif stock_applied:
                change_purchase_stock(db, old["article_id"], -old["quantity"])
                change_purchase_stock(db, article_id, quantity)
            movement_id = old["movement_id"]
            db.execute("""UPDATE contact_movements SET contact_id=?,occurred_on=?,description=?,amount=?
                          WHERE id=?""", (contact_id, day, description, total, movement_id))
            db.execute("""UPDATE accounting_details SET article_id=?,unit=?,unit_cost=?,quantity=?,notes=?,document_id=?
                          WHERE movement_id=?""",
                       (article_id, unit, unit_cost, quantity, notes.strip(), document_id, movement_id))
            return
    movement = db.execute("INSERT INTO contact_movements(contact_id,occurred_on,description,amount) VALUES (?,?,?,?)",
                          (contact_id, day, description, total)).lastrowid
    db.execute("""INSERT INTO accounting_details(movement_id,perfume_id,article_id,unit,unit_cost,quantity,notes,
                  request_key,request_hash,stock_applied,document_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
               (movement, perfume_id, article_id, unit, unit_cost, quantity, notes.strip(), key, fingerprint,
                int(kind == "supplier"), document_id))
    if kind == "customer":
        contact = get_row(db, "SELECT name FROM contacts WHERE id=?", (contact_id,))
        replace_record(db, "balance_movements", None, {
            "direction":"out", "occurred_on":day, "description":(contact["name"] + " · " + description)[:500],
            "amount":total, "contribution_id":movement, "shopify_order":""})


def record_purchase_list(db, data):
    key = data.get("request_key")
    if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9-]{36}", key):
        raise Problem("Riapri la maschera per registrare l’acquisto.")
    lines = data.get("lines")
    if not isinstance(lines, list) or not 1 <= len(lines) <= 50:
        raise Problem("Inserisci da 1 a 50 righe di acquisto.")
    batch_hash = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
    for index, line in enumerate(lines, 1):
        if not isinstance(line, dict):
            raise Problem(f"Riga {index} non valida.")
        row_key = hashlib.sha256(f"purchase-list:{key}:{index}".encode()).hexdigest()[:36]
        try:
            record_accounting(db, {
                "request_key": row_key, "batch_hash": batch_hash,
                "contact": data.get("contact"), "data": data.get("data"),
                "article": line.get("article"), "unit": line.get("unit"),
                "unit_cost": line.get("unit_cost"), "quantity": line.get("quantity"),
                "note": line.get("note", ""),
                **({"document_number": data["document_number"]} if "document_number" in data else {}),
            }, "supplier", reuse_document=index > 1)
        except Problem as error:
            raise Problem(f"Riga {index} · {error}", error.status) from error


def reconcile_purchase_stock(path):
    payload = os.getenv("SCENTORA_PURCHASE_STOCK_RECONCILE")
    if not payload:
        return
    data = json.loads(payload)
    with closing(connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        matches = rows(db, """SELECT d.movement_id,d.article_id,d.stock_applied,a.stock,a.archived,
                                     u.name AS current_unit
                              FROM accounting_details d JOIN contact_movements m ON m.id=d.movement_id
                              JOIN contacts c ON c.id=m.contact_id JOIN articles a ON a.id=d.article_id
                              JOIN units u ON u.id=a.unit
                              WHERE a.code=? AND c.kind='supplier' AND c.name=? COLLATE NOCASE
                              AND m.occurred_on=? AND d.quantity=? AND m.amount=? AND d.unit=? AND d.cancelled=0""",
                       (data["code"], data["supplier"], movement_date(data["date"]),
                        amount(data["quantity"], positive=True), amount(data["total"], positive=True), data["unit"]))
        if len(matches) != 1:
            print("Recupero carico: acquisto non identificato in modo univoco.", flush=True)
            return
        purchase = matches[0]
        if purchase["stock_applied"]:
            return
        if purchase["stock"] != 0 or purchase["archived"] or purchase["current_unit"] != data["unit"]:
            print("Recupero carico: giacenza, unità o stato articolo da verificare.", flush=True)
            return
        adjust_stock(db, {"id": purchase["article_id"], "amount": data["quantity"], "direction": "in"})
        db.execute("UPDATE accounting_details SET stock_applied=1 WHERE movement_id=?", (purchase["movement_id"],))
        stock = db.execute("SELECT stock FROM articles WHERE id=?", (purchase["article_id"],)).fetchone()[0]
    print(f"Recupero carico: completato per {data['code']}, giacenza {Decimal(stock) / SCALE} {data['unit']}", flush=True)


def save_user(db, data, user):
    target = data.get("id")
    role = data.get("role")
    active = data.get("active")
    if role not in ("admin", "operator") or type(active) is not bool:
        raise Problem("Seleziona ruolo e stato validi.")
    if target == user["id"] and (role != "admin" or not active):
        raise Problem("Mantieni attivo il tuo account amministratore.")
    password = data.get("password", "")
    fields = {"name": field(data, "utente"), "role": role, "active": active}
    if password or target is None:
        if not isinstance(password, str) or not PASSWORD_MIN <= len(password) <= 256:
            raise Problem(f"La password deve contenere da {PASSWORD_MIN} a 256 caratteri.")
        fields["password"] = digest(password)
    user_id = replace_record(db, "users", target, fields)
    if target is not None and (password or not active):
        db.execute("DELETE FROM sessions WHERE user_id=?", (user_id,))


def cookie(name, value, age):
    secure = "; Secure" if os.getenv("RENDER") or os.getenv("SCENTORA_SECURE") == "1" else ""
    return ("Set-Cookie", f"{name}={value}; Path=/; Max-Age={age}; HttpOnly; SameSite=Strict{secure}")


def read_json(env, limit=100_000):
    if env.get("CONTENT_TYPE", "").split(";")[0] != "application/json":
        raise Problem("Formato della richiesta non valido.")
    length = int(env.get("CONTENT_LENGTH") or 0)
    if not 0 < length <= limit:
        raise Problem("Richiesta vuota o troppo grande.")
    try:
        data = json.loads(env["wsgi.input"].read(length))
    except (ValueError, UnicodeError):
        raise Problem("Formato della richiesta non valido.")
    if not isinstance(data, dict):
        raise Problem("Formato della richiesta non valido.")
    return data


def archive_backup(db):
    # Use SQLite's backup API so the copy includes committed changes in the WAL.
    archive = BytesIO()
    with TemporaryDirectory(prefix="scentora-backup-") as directory:
        database = Path(directory) / "scentora.sqlite"
        with closing(connect(database)) as snapshot, snapshot:
            db.backup(snapshot)
            snapshot.execute("DELETE FROM sessions")
            snapshot.execute("DELETE FROM login_attempts")
        with ZipFile(archive, "w", compression=ZIP_DEFLATED) as backup:
            backup.write(database, "scentora.sqlite")
            backup.writestr("tabella-equivalenze.json", json.dumps(EQUIVALENCES, ensure_ascii=False, indent=2))
    return archive.getvalue()


def save_cost_scenario(db, data):
    perfume = integer(data.get("perfume"))
    get_row(db, "SELECT id FROM perfumes WHERE id=?", (perfume,))
    name = field(data, "name", 80)
    price = amount(data.get("price"))
    if price % CENT:
        raise Problem("Inserisci un prezzo con al massimo due decimali.")
    extras = data.get("extras")
    if not isinstance(extras, list) or len(extras) != 3:
        raise Problem("La simulazione richiede tre righe di costo.")
    clean = []
    for row in extras:
        if not isinstance(row, dict):
            raise Problem("Riga di costo non valida.")
        label = row.get("label", "")
        if not isinstance(label, str) or len(label) > 120:
            raise Problem("Descrizione del costo troppo lunga.")
        clean.append({"label": label.strip(), "cost": amount(row["cost"]) if row.get("cost") else None})
    encoded = json.dumps(clean, ensure_ascii=False)
    db.execute("""INSERT INTO cost_scenarios(perfume_id,name,name_key,price,extras)
                  VALUES(?,?,?,?,?) ON CONFLICT(perfume_id,name_key) DO UPDATE SET
                  name=excluded.name,price=excluded.price,extras=excluded.extras""",
               (perfume,name,name.casefold(),price,encoded))
    return rows(db, "SELECT id,perfume_id,name,price,extras FROM cost_scenarios ORDER BY name_key")


STOCK_ACTIONS = {
    "unload": "Rientro distinta da scarico", "unload-list": "Rientro distinta da scarico a lista",
    "stock": "Movimentazione manuale", "produce": "Produzione", "produce-list": "Produzione a lista",
    "edit-movement": "Correzione produzione", "cancel-movement": "Storno produzione",
    "purchase": "Acquisto", "purchase-list": "Acquisto a lista",
    "edit-purchase": "Correzione acquisto", "delete-purchase": "Storno acquisto",
}


CARD_FIELDS = ("display_name", "tagline", "concentration", "gender", "size", "description", "top", "heart", "base", "character", "reference")


def save_perfume_card(db, data):
    pid = integer(data.get("id"))
    get_row(db, "SELECT id FROM perfumes WHERE id=?", (pid,))
    contents = {}
    for field in CARD_FIELDS:
        value = data.get(field, "")
        if not isinstance(value, str) or len(value) > 2000:
            raise Problem("Testo della scheda non valido (massimo 2000 caratteri per campo).")
        contents[field] = value.strip()
    db.execute("INSERT INTO perfume_cards VALUES(?,?) ON CONFLICT(perfume_id) DO UPDATE SET contents=excluded.contents", (pid,json.dumps(contents, ensure_ascii=False)))


def save_perfume_photo(db, data):
    perfume_id = integer(data.get("id"))
    get_row(db, "SELECT id FROM perfumes WHERE id=?", (perfume_id,))
    if "photo" not in data:
        raise Problem("Seleziona una foto.")
    photo = data["photo"]
    if photo is None:
        db.execute("DELETE FROM perfume_photos WHERE perfume_id=?", (perfume_id,))
        return
    try:
        if not isinstance(photo, str) or not 0 < len(photo) <= 400_000:
            raise ValueError()
        jpeg = base64.b64decode(photo, validate=True)
        if not jpeg.startswith(b"\xff\xd8\xff") or not jpeg.endswith(b"\xff\xd9"):
            raise ValueError()
    except (ValueError, binascii.Error):
        raise Problem("Foto non valida o troppo grande.")
    db.execute("""INSERT INTO perfume_photos(perfume_id,jpeg) VALUES (?,?)
                  ON CONFLICT(perfume_id) DO UPDATE SET jpeg=excluded.jpeg""", (perfume_id,jpeg))


def api(env, path, method):
    cookies = SimpleCookie(env.get("HTTP_COOKIE", ""))
    session = cookies["scentora"].value if "scentora" in cookies else ""
    headers = []
    if DEMO:
        demo_id = cookies["scentora_demo"].value if "scentora_demo" in cookies else ""
        if not re.fullmatch(r"[a-f0-9]{32}", demo_id):
            demo_id = secrets.token_hex(16)
            headers.append(cookie("scentora_demo", demo_id, 86400))
        directory = Path("/tmp/scentora-demo")
        directory.mkdir(mode=0o700, exist_ok=True)
        demo_db = directory / (demo_id + ".sqlite")
        if not demo_db.exists():
            files = list(directory.glob("*.sqlite"))
            for old in files:
                try:
                    if old.stat().st_mtime < time() - 86400:
                        old.unlink()
                except FileNotFoundError:
                    pass
            if len(list(directory.glob("*.sqlite"))) >= 500:
                raise Problem("Demo al completo. Riprova più tardi.", "503 Service Unavailable")
            initialize(demo_db, demo=True)
        path_db = str(demo_db)
    else:
        path_db = DB
    with closing(connect(path_db)) as db, db:
        if DEMO:
            upgrade_schema(db)
        if method == "POST":
            data = read_json(env, 98_100_000 if path == "/api/market-record" else 410_000 if path == "/api/perfume-photo" else 100_000)
            if path != "/api/shopify-sync":
                db.execute("BEGIN IMMEDIATE")
        if path == "/api/login" and method == "POST" and not DEMO:
            result, status, token = login(db, data, env.get("HTTP_X_RENDER_CLIENT_IP") or env.get("REMOTE_ADDR", ""))
            if token:
                headers.append(cookie("scentora", token, SESSION_SECONDS))
            return result, status, headers
        user = (db.execute("SELECT id,name,role FROM users WHERE id=1").fetchone() if DEMO else
                db.execute("""SELECT u.id,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id
                              WHERE s.token=? AND s.expires>? AND u.active=1""",
                           (session, int(time()))).fetchone())
        if not user:
            return {"error": "Accedi per continuare."}, "401 Unauthorized", headers
        if path == "/api/backup" and method == "GET":
            if user["role"] != "admin":
                raise Problem("Operazione riservata agli amministratori.", "403 Forbidden")
            filename = f"scentora-backup-{date.today().isoformat()}.zip"
            headers.append(("Content-Disposition", f'attachment; filename="{filename}"'))
            return archive_backup(db), "200 OK", headers
        market_pdf = re.fullmatch(r"/api/market/([1-9][0-9]{0,15})/(?:document|documents/([1-9][0-9]{0,15}))", path)
        if market_pdf and method == "GET":
            document = get_row(db, """SELECT d.contents FROM market_documents d
                                     JOIN market_records m ON m.id=d.record_id
                                     WHERE m.id=? AND m.archived=0 AND (? IS NULL OR d.id=?) ORDER BY d.id LIMIT 1""",
                               (int(market_pdf[1]), int(market_pdf[2]) if market_pdf[2] else None,
                                int(market_pdf[2]) if market_pdf[2] else None))
            headers.append(("Content-Disposition", f'inline; filename="mercato-{market_pdf[1]}-{market_pdf[2] or "documento"}.pdf"'))
            return bytes(document["contents"]), "200 OK", headers
        photo = re.fullmatch(r"/api/perfumes/([1-9][0-9]{0,15})/photo", path)
        if photo and method == "GET":
            row = get_row(db, "SELECT jpeg FROM perfume_photos WHERE perfume_id=?", (int(photo[1]),))
            return row["jpeg"], "200 OK", headers
        if path == "/api/state" and method == "GET":
            db.execute("BEGIN")
            return state(db, user), "200 OK", headers
        ledger = re.fullmatch(r"/api/contacts/([1-9][0-9]{0,15})/ledger", path)
        if ledger and method == "GET":
            contact_id = integer(int(ledger[1]))
            db.execute("BEGIN")
            get_row(db, "SELECT id FROM contacts WHERE id=?", (contact_id,))
            movements = rows(db, """SELECT m.occurred_on,m.description,m.amount,d.notes FROM contact_movements m
                                   LEFT JOIN accounting_details d ON d.movement_id=m.id
                                   WHERE m.contact_id=? AND COALESCE(d.cancelled,0)=0 ORDER BY m.occurred_on DESC,m.id DESC""", (contact_id,))
            movements += rows(db, """SELECT occurred_on,'Vendita privata' AS description,amount,notes
                FROM private_cash WHERE client_id=? AND kind='sale' AND cancelled=0""", (contact_id,))
            movements.sort(key=lambda row: row["occurred_on"], reverse=True)
            return {"movements": movements}, "200 OK", headers
        history = re.fullmatch(r"/api/articles/([1-9][0-9]{0,15})/history", path)
        if history and method == "GET":
            return {"entries": rows(db, """SELECT day,action,delta,balance,document FROM article_history
                WHERE article_id=? ORDER BY (balance IS NULL), CASE WHEN balance IS NULL THEN day END DESC,id DESC""",
                (integer(int(history[1])),))}, "200 OK", headers
        if method != "POST":
            raise Problem("Pagina non trovata.", "404 Not Found")
        action = path.removeprefix("/api/")
        if action == "ecommerce-order-status":
            save_ecommerce_status(db, data)
            return {"saved": True}, "200 OK", headers
        if action == "shopify-sync":
            if DEMO or user["role"] != "admin":
                raise Problem("Sincronizzazione riservata agli amministratori del gestionale.", "403 Forbidden")
            return sync_shopify(db), "200 OK", headers
        if action == "simulate-production-list":
            return simulate_production_list(db, data), "200 OK", headers
        if action == "cost-scenario":
            return {"scenarios": save_cost_scenario(db, data)}, "200 OK", headers
        stock_action = STOCK_ACTIONS.get(action)
        if stock_action:
            history_start = db.execute("SELECT COALESCE(MAX(id),0) FROM article_history").fetchone()[0]
            document = data.get("document_number")
            if action == "delete-purchase":
                previous = db.execute("""SELECT p.number FROM accounting_details d
                                         JOIN purchase_documents p ON p.id=d.document_id WHERE d.movement_id=?""",
                                      (integer(data.get("id")),)).fetchone()
                document = previous["number"] if previous else None
        if action == "logout":
            db.execute("DELETE FROM sessions WHERE token=?", (session,))
            headers.append(cookie("scentora", "", 0))
        elif action == "article":
            save_article(db, data)
        elif action == "delete-article":
            delete_article(db, data)
        elif action == "stock":
            adjust_stock(db, data)
        elif action == "perfume-card":
            save_perfume_card(db, data)
        elif action == "perfume-photo":
            save_perfume_photo(db, data)
        elif action == "perfume":
            save_perfume(db, data)
        elif action == "produce":
            produce(db, data, user)
        elif action == "produce-list":
            produce_list(db, data, user)
        elif action == "unload-list":
            unload_list(db, data, user)
        elif action == "unload":
            unload_perfume(db, data, user)
        elif action == "edit-movement":
            edit_movement(db, data)
        elif action == "cancel-movement":
            cancel_movement(db, data)
        elif action == "private-sale-list":
            save_private_sale_list(db, data)
        elif action in ("private-sale", "cash-withdrawal"):
            save_private_cash(db, data, "sale" if action == "private-sale" else "withdrawal")
        elif action == "delete-private-cash":
            delete_private_cash(db, data)
        elif action == "pass-ecommerce-balance":
            pass_ecommerce_to_balance(db, data)
        elif action == "balance-movement":
            save_balance_movement(db, data)
        elif action == "delete-balance-movement":
            delete_balance_movement(db, data)
        elif action == "market-record":
            save_market_record(db, data)
        elif action == "delete-market-record":
            delete_market_record(db, data)
        elif action == "sponsored-note":
            save_sponsored_note(db, data)
        elif action == "delete-sponsored-note":
            delete_sponsored_note(db, data)
        elif action == "contact":
            save_contact(db, data)
        elif action == "delete-contact":
            delete_contact(db, data)
        elif action == "edit-purchase":
            record_accounting(db, data, "supplier", purchase_for_change(db, data))
        elif action == "delete-purchase":
            cancel_purchase(db, data)
        elif action == "purchase-list":
            record_purchase_list(db, data)
        elif action in ("receipt", "purchase"):
            record_accounting(db, data, "customer" if action == "receipt" else "supplier")
        elif action == "equipment-list":
            save_equipment_list(db, data)
        elif action == "equipment":
            save_equipment(db, data)
        elif action == "delete-equipment":
            db.execute("DELETE FROM equipment WHERE id=?", (integer(data.get("id")),))
        elif action in {"vat-code", "delete-vat-code"}:
            if user["role"] != "admin":
                raise Problem("Operazione riservata agli amministratori.", "403 Forbidden")
            if action == "vat-code":
                save_vat_code(db, data)
            else:
                record_id = integer(data.get("id"))
                get_row(db, "SELECT id FROM vat_codes WHERE id=? AND archived=0", (record_id,))
                db.execute("UPDATE vat_codes SET archived=1 WHERE id=?", (record_id,))
        elif action == "unit":
            if user["role"] != "admin":
                raise Problem("Operazione riservata agli amministratori.", "403 Forbidden")
            replace_record(db, "units", None, {"name": field(data, "unità", 24)})
        elif action == "user":
            if user["role"] != "admin":
                raise Problem("Operazione riservata agli amministratori.", "403 Forbidden")
            save_user(db, data, user)
        else:
            raise Problem("Pagina non trovata.", "404 Not Found")
        if stock_action:
            db.execute("""UPDATE article_history SET action=?,day=COALESCE(?,day),document=? WHERE id>?""",
                       (stock_action, data.get("data") if action in {"produce","produce-list","unload","unload-list","purchase","purchase-list"} else None,
                        document.strip() if isinstance(document,str) and document.strip() else None, history_start))
        return {"ok": True}, "200 OK", headers


def application(env, start_response):
    path = env["PATH_INFO"]
    method = env["REQUEST_METHOD"]
    headers = [
        ("X-Content-Type-Options", "nosniff"),
        ("Referrer-Policy", "same-origin"),
        ("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"),
        ("Cache-Control", "no-store"),
    ]
    status = "200 OK"
    mime = "application/json"
    try:
        if method == "GET" and path in ASSETS:
            filename, mime = ASSETS[path]
            body = (ROOT / "static" / filename).read_bytes()
        elif method == "GET" and path == "/health":
            if not DEMO:
                with closing(connect(DB)) as db:
                    db.execute("SELECT 1 FROM users LIMIT 1").fetchone()
            body = b'{"ok":true}'
        elif path.startswith("/api/"):
            if method == "POST" and env.get("HTTP_SEC_FETCH_SITE") == "cross-site":
                raise Problem("Richiesta non autorizzata.", "403 Forbidden")
            result, status, extra = api(env, path, method)
            headers.extend(extra)
            if isinstance(result, bytes):
                mime = "application/pdf" if path.startswith("/api/market/") else "image/jpeg" if path.endswith("/photo") else "application/zip"
                body = result
            else:
                body = json.dumps(result, ensure_ascii=False).encode()
        else:
            raise Problem("Pagina non trovata.", "404 Not Found")
    except Problem as error:
        status, body = error.status, json.dumps({"error": str(error)}).encode()
    except sqlite3.IntegrityError:
        status = "409 Conflict"
        body = json.dumps({"error": "Il codice o il nome è già presente."}).encode()
    except Exception:
        logging.exception("Errore durante la richiesta")
        status = "500 Internal Server Error"
        body = json.dumps({"error": "Si è verificato un errore. Riprova."}).encode()
    content_type = mime if mime in {"application/zip", "image/jpeg", "application/pdf"} else mime + "; charset=utf-8"
    start_response(status, headers + [("Content-Type", content_type),
                                     ("Content-Length", str(len(body)))])
    return [body]


def import_shopify_records(db, data):
    shop = data.get("shop", "")
    if not isinstance(shop, str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]*\.myshopify\.com", shop):
        raise Problem("Negozio Shopify non valido.")
    customers, orders = data.get("customers"), data.get("orders")
    if not isinstance(customers, list) or not isinstance(orders, list) or len(customers)>10000 or len(orders)>10000:
        raise Problem("Dati di importazione non validi.")
    batch = hashlib.sha256(json.dumps(data,sort_keys=True).encode()).hexdigest()
    existing = db.execute("SELECT customers,orders,lines FROM shopify_import_batches WHERE batch=?", (batch,)).fetchone()
    if existing:
        return {**dict(existing), "already_imported": True}
    def source_id(value, resource):
        if not isinstance(value, str) or not re.fullmatch(r"gid://shopify/" + resource + r"/[0-9]+", value):
            raise Problem("Identificativo Shopify non valido.")
        return value
    def text_value(row, key, limit=500):
        value = row.get(key, "")
        if not isinstance(value, str) or len(value)>limit:
            raise Problem("Testo Shopify non valido.")
        return value
    def monetary(row, key):
        value = amount(row.get(key))
        if value % CENT:
            raise Problem("Importo Shopify con precisione non valida.")
        return value
    with db:
        db.execute("SAVEPOINT shopify_import")
        try:
            for customer in customers:
                sid = source_id(customer.get("id"),"Customer")
                fields = {key:text_value(customer,key) for key in ("name","email","phone","address","city","zip","province","country")}
                fields["source_store"] = shop
                existing_customer = db.execute("SELECT id,source_store FROM ecommerce_customers WHERE source_customer_id=?", (sid,)).fetchone()
                if existing_customer and existing_customer["source_store"] not in ("",shop):
                    raise Problem("Cliente associato a un negozio diverso.")
                if existing_customer:
                    replace_record(db,"ecommerce_customers",existing_customer["id"],fields)
                else:
                    replace_record(db,"ecommerce_customers",None,{"source_customer_id":sid,**fields})
            line_count = 0
            perfume_names = {row["name"].casefold():row["id"] for row in rows(db,"SELECT id,name FROM perfumes")}
            for order in orders:
                sid = source_id(order.get("id"),"Order")
                customer_id = None
                if order.get("customer_id"):
                    cid = source_id(order["customer_id"],"Customer")
                    customer_id = get_row(db,"SELECT id FROM ecommerce_customers WHERE source_customer_id=? AND source_store=?", (cid,shop))["id"]
                try:
                    occurred = datetime.fromisoformat(order["created"].replace("Z","+00:00")).astimezone(ZoneInfo("Europe/Rome")).date().isoformat()
                except (KeyError, ValueError, TypeError):
                    raise Problem("Data ordine Shopify non valida.")
                fields = {"number":text_value(order,"number",80),"occurred_on":occurred,"customer_id":customer_id,
                          "currency":text_value(order,"currency",3),"payment_status":text_value(order,"payment_status",50),
                          "fulfillment_status":text_value(order,"fulfillment_status",80),
                          "cancelled_at":text_value(order,"cancelled_at",80),"updated_at":text_value(order,"updated",80),
                          "source_store":shop,"test":int(order.get("test") is True)}
                if fields["currency"] != "EUR":
                    raise Problem("Questa importazione richiede ordini in EUR.")
                fields.update({key:monetary(order,key) for key in ("total","subtotal","paid","refunded","shipping","taxes","discount")})
                previous = db.execute("SELECT id,source_store,updated_at FROM ecommerce_orders WHERE source_order_id=?", (sid,)).fetchone()
                if previous and previous["source_store"] not in ("",shop):
                    raise Problem("Ordine associato a un negozio diverso.")
                if previous and previous["updated_at"] and fields["updated_at"] < previous["updated_at"]:
                    continue
                oid = replace_record(db,"ecommerce_orders",previous["id"] if previous else None,fields if previous else {"source_order_id":sid,**fields})
                lines = order.get("lines")
                if not isinstance(lines,list) or len(lines)>1000:
                    raise Problem("Righe ordine Shopify non valide.")
                db.execute("DELETE FROM ecommerce_order_lines WHERE order_id=?", (oid,))
                for line in lines:
                    lid = source_id(line.get("id"),"LineItem")
                    quantity = integer(line.get("quantity"))
                    current = line.get("current_quantity")
                    if type(current) is not int or not 0<=current<=quantity:
                        raise Problem("Quantità residua Shopify non valida.")
                    name = text_value(line,"name")
                    normalized = re.split(r"\s+[–—-]\s+",name,maxsplit=1)[0].strip().casefold()
                    replace_record(db,"ecommerce_order_lines",None,{"order_id":oid,"source_line_id":lid,
                        "perfume_id":perfume_names.get(normalized),"sku":text_value(line,"sku",120),"name":name,
                        "quantity":quantity,"current_quantity":current,"unit_price":monetary(line,"unit_price"),"total":monetary(line,"total")})
                    line_count += 1
            db.execute("INSERT INTO shopify_import_batches VALUES (?,?,?,?)",(batch,len(customers),len(orders),line_count))
            db.execute("RELEASE shopify_import")
        except Exception:
            db.execute("ROLLBACK TO shopify_import")
            db.execute("RELEASE shopify_import")
            raise
    return {"customers":len(customers),"orders":len(orders),"lines":line_count,"already_imported":False}


SHOPIFY_TOKEN = {}
SHOPIFY_LOCK = Lock()


def shopify_configured():
    return all(os.getenv(key, "").strip() for key in ("SHOPIFY_SHOP", "SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET"))


def shopify_shop():
    shop = os.getenv("SHOPIFY_SHOP", "").strip().lower()
    if "." not in shop:
        shop += ".myshopify.com"
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*\.myshopify\.com", shop):
        raise Problem("Controlla SHOPIFY_SHOP sul server: deve essere il dominio myshopify.com del negozio.")
    return shop


def shopify_last_sync(db):
    if not shopify_configured():
        return None
    try:
        row = db.execute("SELECT completed_at FROM shopify_sync_state WHERE shop=?", (shopify_shop(),)).fetchone()
        return row[0] if row else None
    except Problem:
        return None


class ShopifyNoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def shopify_http(url, data, headers):
    request = Request(url, data=data, headers=headers, method="POST")
    try:
        with build_opener(ShopifyNoRedirect()).open(request, timeout=20) as response:
            raw = response.read(10_000_001)
        if len(raw) > 10_000_000:
            raise Problem("Risposta Shopify troppo grande. Nessun dato importato.")
        result = json.loads(raw)
        if not isinstance(result, dict):
            raise ValueError()
        return result
    except HTTPError as error:
        if error.code == 401:
            SHOPIFY_TOKEN.clear()
            raise Problem("Shopify non autorizza il collegamento. Verifica ID client, segreto client e installazione dell’app nel negozio.")
        if error.code == 403:
            raise Problem("Shopify nega l’accesso: verifica i permessi read_orders e read_customers e l’accesso ai dati dei clienti.")
        if error.code == 429:
            raise Problem("Shopify ha raggiunto il limite di richieste. Riprova tra un minuto.")
        raise Problem("Collegamento Shopify non riuscito (HTTP " + str(error.code) + "). Riprova o verifica la configurazione dell’app.")
    except (URLError, TimeoutError, OSError):
        raise Problem("Shopify non risponde. Riprova tra qualche minuto.")
    except (ValueError, UnicodeError):
        raise Problem("Risposta Shopify non valida. Nessun dato importato.")


def shopify_graphql(query, variables=None):
    if not shopify_configured():
        raise Problem("Collegamento Shopify da configurare sul server.")
    shop = shopify_shop()
    if SHOPIFY_TOKEN.get("shop") != shop or SHOPIFY_TOKEN.get("expires", 0) <= time():
        token = shopify_http("https://" + shop + "/admin/oauth/access_token", urlencode({
            "grant_type": "client_credentials", "client_id": os.environ["SHOPIFY_CLIENT_ID"].strip(),
            "client_secret": os.environ["SHOPIFY_CLIENT_SECRET"].strip()}).encode(),
            {"Content-Type": "application/x-www-form-urlencoded"})
        scopes = set(token.get("scope", "").split(","))
        if not token.get("access_token") or not {"read_orders", "read_customers"}.issubset(scopes):
            raise Problem("L’app Shopify deve avere i permessi read_orders e read_customers. Aggiorna la versione e l’installazione.")
        SHOPIFY_TOKEN.update(shop=shop, value=token["access_token"], expires=time()+int(token.get("expires_in", 0))-120)
    result = shopify_http("https://" + shop + "/admin/api/2026-10/graphql.json",
        json.dumps({"query":query,"variables":variables or {}}).encode(),
        {"Content-Type":"application/json", "X-Shopify-Access-Token":SHOPIFY_TOKEN["value"]})
    if result.get("errors"):
        codes = {e.get("extensions", {}).get("code") for e in result["errors"]}
        if "ACCESS_DENIED" in codes:
            raise Problem("Shopify nega l’accesso ai dati: controlla i permessi dell’app e i dati protetti dei clienti.")
        if "THROTTLED" in codes:
            raise Problem("Limite Shopify raggiunto. Riprova tra un minuto.")
        raise Problem("Shopify non ha completato la lettura dei dati. Nessun dato importato; verifica la configurazione dell’app.")
    if not isinstance(result.get("data"), dict):
        raise Problem("Dati Shopify incompleti. Nessun dato importato.")
    return result["data"]


SHOPIFY_CUSTOMER_FIELDS = """id firstName lastName defaultEmailAddress{emailAddress}
    defaultPhoneNumber{phoneNumber} defaultAddress{address1 address2 city zip province country}"""
SHOPIFY_LINE_FIELDS = """id title sku quantity currentQuantity
    originalUnitPriceSet{shopMoney{amount currencyCode}} discountedTotalSet{shopMoney{amount currencyCode}}"""
SHOPIFY_ORDER_FIELDS = """id name createdAt updatedAt test cancelledAt displayFinancialStatus displayFulfillmentStatus
    email currencyCode customer{id}
    currentTotalPriceSet{shopMoney{amount currencyCode}} currentSubtotalPriceSet{shopMoney{amount currencyCode}}
    currentTotalTaxSet{shopMoney{amount currencyCode}} totalShippingPriceSet{shopMoney{amount currencyCode}}
    totalReceivedSet{shopMoney{amount currencyCode}} totalRefundedSet{shopMoney{amount currencyCode}}
    currentTotalDiscountsSet{shopMoney{amount currencyCode}}"""


def fetch_shopify_snapshot():
    deadline = time()+100
    def pages(query, key, variables=None, maximum=10000):
        records, after = [], None
        while True:
            if time() > deadline:
                raise Problem("La lettura Shopify richiede troppo tempo. Nessun dato importato: riprova.")
            data = shopify_graphql(query, {**(variables or {}), "after":after})
            connection = data.get(key)
            if not isinstance(connection, dict) or not isinstance(connection.get("nodes"), list):
                raise Problem("Elenco Shopify incompleto. Nessun dato importato.")
            records.extend(connection["nodes"])
            if len(records)>maximum:
                raise Problem("Elenco Shopify oltre il limite di importazione. Nessun dato importato.")
            page = connection["pageInfo"]
            if not page["hasNextPage"]:
                return records
            cursor = page.get("endCursor")
            if not cursor or cursor == after:
                raise Problem("Paginazione Shopify incompleta. Nessun dato importato.")
            after = cursor
    customers = pages("query($after:String){customers(first:100,after:$after){nodes{"+SHOPIFY_CUSTOMER_FIELDS+"}pageInfo{hasNextPage endCursor}}}", "customers")
    orders = pages("query($after:String){orders(first:10,after:$after,sortKey:UPDATED_AT){nodes{"+SHOPIFY_ORDER_FIELDS+
        " lineItems(first:25){nodes{"+SHOPIFY_LINE_FIELDS+"}pageInfo{hasNextPage endCursor}}}pageInfo{hasNextPage endCursor}}}", "orders")
    result = {"shop":shopify_shop(), "customers":[], "orders":[]}
    for customer in customers:
        address = customer.get("defaultAddress") or {}
        result["customers"].append({"id":customer["id"],
            "name":" ".join(filter(None,[customer.get("firstName"),customer.get("lastName")])) or "Cliente Shopify",
            "email":(customer.get("defaultEmailAddress") or {}).get("emailAddress") or "",
            "phone":(customer.get("defaultPhoneNumber") or {}).get("phoneNumber") or "",
            "address":" ".join(filter(None,[address.get("address1"),address.get("address2")])),
            **{key:address.get(key) or "" for key in ("city","zip","province","country")}})
    customer_ids = {c["id"] for c in result["customers"]}
    for order in orders:
        connection = order["lineItems"]
        lines = list(connection["nodes"])
        while connection["pageInfo"]["hasNextPage"]:
            if time()>deadline or len(lines)>=1000:
                raise Problem("Ordine Shopify troppo grande. Nessun dato importato.")
            cursor = connection["pageInfo"]["endCursor"]
            data = shopify_graphql("query($id:ID!,$after:String){order(id:$id){lineItems(first:100,after:$after){nodes{"+
                SHOPIFY_LINE_FIELDS+"}pageInfo{hasNextPage endCursor}}}}", {"id":order["id"],"after":cursor})
            connection = data["order"]["lineItems"]
            lines.extend(connection["nodes"])
            if connection["pageInfo"]["hasNextPage"] and connection["pageInfo"]["endCursor"] == cursor:
                raise Problem("Righe ordine Shopify incomplete. Nessun dato importato.")
        def money(field):
            value = order[field]["shopMoney"]
            if value["currencyCode"] != "EUR":
                raise Problem("La sincronizzazione richiede importi in EUR.")
            return value["amount"]
        cid = (order.get("customer") or {}).get("id")
        if cid and cid not in customer_ids:
            raise Problem("Cliente ordine assente dall’elenco Shopify. Riprova la sincronizzazione.")
        result["orders"].append({"id":order["id"],"number":order["name"],"created":order["createdAt"],
            "updated":order["updatedAt"],"customer_id":cid,"currency":order["currencyCode"],
            "payment_status":order["displayFinancialStatus"],"fulfillment_status":order["displayFulfillmentStatus"],
            "cancelled_at":order.get("cancelledAt") or "","test":order["test"],
            **{key:money(field) for key,field in {"total":"currentTotalPriceSet","subtotal":"currentSubtotalPriceSet",
                "paid":"totalReceivedSet","refunded":"totalRefundedSet","taxes":"currentTotalTaxSet",
                "shipping":"totalShippingPriceSet","discount":"currentTotalDiscountsSet"}.items()},
            "lines":[{"id":line["id"],"name":line["title"],"sku":line.get("sku") or "",
                "quantity":line["quantity"],"current_quantity":line["currentQuantity"],
                "unit_price":line["originalUnitPriceSet"]["shopMoney"]["amount"],
                "total":line["discountedTotalSet"]["shopMoney"]["amount"]} for line in lines]})
    return result


def sync_shopify(db):
    if not SHOPIFY_LOCK.acquire(blocking=False):
        raise Problem("Sincronizzazione già in corso. Attendi il completamento.")
    try:
        data = fetch_shopify_snapshot()
        new_customers = sum(not db.execute("SELECT 1 FROM ecommerce_customers WHERE source_customer_id=?",(c["id"],)).fetchone() for c in data["customers"])
        new_orders = sum(not db.execute("SELECT 1 FROM ecommerce_orders WHERE source_order_id=?",(o["id"],)).fetchone() for o in data["orders"])
        result = import_shopify_records(db, data)
        completed = datetime.now(ZoneInfo("Europe/Rome")).isoformat(timespec="seconds")
        with db:
            db.execute("INSERT INTO shopify_sync_state VALUES (?,?) ON CONFLICT(shop) DO UPDATE SET completed_at=excluded.completed_at", (data["shop"], completed))
        return {**result,"new_customers":new_customers,"new_orders":new_orders,"last_sync":completed}
    finally:
        SHOPIFY_LOCK.release()


def initial_shopify_sync(path):
    if not shopify_configured():
        return
    try:
        with closing(connect(path)) as db:
            if shopify_last_sync(db):
                return
            result = sync_shopify(db)
        print("Sincronizzazione Shopify: " + json.dumps(result), flush=True)
    except Problem as error:
        print("Sincronizzazione Shopify: " + str(error), flush=True)
    except Exception:
        print("Sincronizzazione Shopify non completata. Riprova dal pulsante nel gestionale.", flush=True)


def import_shopify_environment(path):
    payload = os.getenv("SCENTORA_SHOPIFY_IMPORT")
    if not payload:
        return
    data = json.loads(payload)
    with closing(connect(path)) as db:
        batch = hashlib.sha256(json.dumps(data,sort_keys=True).encode()).hexdigest()
        if not db.execute("SELECT 1 FROM shopify_import_batches WHERE batch=?", (batch,)).fetchone():
            backup_path = Path(path).parent / ("shopify-prima-importazione-" + batch[:12] + ".sqlite")
            if not backup_path.exists():
                with closing(connect(backup_path)) as snapshot:
                    db.backup(snapshot)
                backup_path.chmod(0o600)
        result = import_shopify_records(db,data)
    print("Importazione Shopify: " + json.dumps(result), flush=True)


def import_articles(path):
    payload = os.getenv("SCENTORA_ARTICLE_IMPORT")
    if not payload:
        return
    articles = json.loads(payload)
    if not isinstance(articles, list) or not articles:
        raise RuntimeError("Importazione articoli: elenco non valido.")
    batch = hashlib.sha256(payload.encode()).hexdigest()
    with closing(connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS article_imports (batch TEXT PRIMARY KEY)")
        if db.execute("SELECT 1 FROM article_imports WHERE batch=?", (batch,)).fetchone():
            return
        inserted = 0
        for item in articles:
            code = field(item, "code", 40)
            name = field(item, "name")
            unit_name = field(item, "unit", 24)
            unit = get_row(db, "SELECT id FROM units WHERE name=?", (unit_name,))["id"]
            cost = amount(item["cost"] if item["cost"] is not None else 0)
            stock = amount(item["stock"] if item["stock"] is not None else 0)
            check_unit(db, unit, stock)
            inserted += db.execute(
                """INSERT INTO articles(code,name,unit,cost,stock) VALUES (?,?,?,?,?)
                   ON CONFLICT(code) DO NOTHING""", (code, name, unit, cost, stock)
            ).rowcount
        db.execute("INSERT INTO article_imports VALUES (?)", (batch,))
    print(f"Importazione articoli completata: {inserted} inseriti, "
          f"{len(articles)-inserted} già presenti.", flush=True)


def import_perfumes(path):
    payload = os.getenv("SCENTORA_PERFUME_IMPORT")
    if not payload:
        return
    data = json.loads(payload)
    names = data["names"]
    if not isinstance(names, list) or not names:
        raise RuntimeError("Importazione profumi: elenco non valido.")
    price = amount(data["price"], positive=True)
    unit_name = field(data, "unit", 24)
    batch = hashlib.sha256(payload.encode()).hexdigest()
    with closing(connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS perfume_imports (batch TEXT PRIMARY KEY)")
        if db.execute("SELECT 1 FROM perfume_imports WHERE batch=?", (batch,)).fetchone():
            return
        unit = get_row(db, "SELECT id FROM units WHERE name=?", (unit_name,))["id"]
        inserted = 0
        for value in names:
            name = field({"nome": value}, "nome")
            inserted += db.execute(
                """INSERT INTO perfumes(name,unit,price) VALUES (?,?,?)
                   ON CONFLICT(name) DO NOTHING""", (name, unit, price)
            ).rowcount
        db.execute("INSERT INTO perfume_imports VALUES (?)", (batch,))
    print(f"Importazione profumi completata: {inserted} inseriti, "
          f"{len(names)-inserted} già presenti.", flush=True)


def apply_article_bulk_update(path):
    payload = os.getenv("SCENTORA_ARTICLE_BULK_UPDATE")
    if not payload:
        return
    data = json.loads(payload)
    batch = field(data, "batch")
    supplier = field(data, "fornitore")
    cost = amount(data.get("cost"))
    with closing(connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS article_bulk_updates (batch TEXT PRIMARY KEY)")
        if db.execute("SELECT 1 FROM article_bulk_updates WHERE batch=?", (batch,)).fetchone():
            return
        contact = db.execute("""SELECT id FROM contacts WHERE kind='supplier' AND archived=0 AND name=? COLLATE NOCASE
                                ORDER BY id LIMIT 1""", (supplier,)).fetchone()
        supplier_id = contact["id"] if contact else db.execute(
            "INSERT INTO contacts(kind,name,address,city,phone) VALUES ('supplier',?,'','','')",
            (supplier,)).lastrowid
        count = db.execute("UPDATE articles SET cost=?, supplier_id=? WHERE archived=0", (cost, supplier_id)).rowcount
        db.execute("INSERT INTO article_bulk_updates VALUES (?)", (batch,))
    print(f"Aggiornamento articoli {batch}: {count} articoli impostati.", flush=True)


if not DEMO:
    initialize(DB)
    import_articles(DB)
    import_perfumes(DB)
    apply_article_bulk_update(DB)
    reconcile_purchase_stock(DB)
    import_shopify_environment(DB)
    initial_shopify_sync(DB)

if __name__ == "__main__":
    with make_server("0.0.0.0", int(os.getenv("PORT", "8000")), application) as server:
        server.serve_forever()




