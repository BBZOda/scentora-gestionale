"use strict";

const root = document.querySelector("#app");
const dialog = document.querySelector("#dialog");
const notifications = document.querySelector("#notifications");
const sections = {
  dashboard: ["Panoramica", "home"],
  analysis: ["Analisi Costo", "list"],
  articles: ["Articoli di base", "box"],
  perfumes: ["Profumi", "bottle"],
  movements: ["Produzione", "clock"],
  "sponsored-notes": ["Note Sponsorizzate", "list"],
  market: ["Gestione Mercato", "list"],
  suppliers: ["Fornitori", "box"],
  clients: ["Clienti", "users"],
  "private-sales": ["Vendita privata", "wallet"],
  cash: ["Cassa Cash", "wallet"],
  balance: ["Gestione Bilancio", "wallet"],
  receipts: ["Apporto Soci", "wallet"],
  customers: ["Apporto Soci", "users"],
  "ecommerce-sales": ["Vendite E-commerce", "wallet"],
  "ecommerce-customers": ["Clienti E-commerce", "users"],
  purchases: ["Acquisto Articoli", "wallet"],
  units: ["Elenchi", "list"],
  vat_codes: ["Codici IVA", "list"],
  equivalents: ["Tabella Equivalenze", "list"],
  documents: ["Documenti acquisto", "list"],
  equipment: ["Attrezzi per Produzione", "box"],
  users: ["Utenti", "users"],
  archives: ["Gestione Archivi", "box"],
};
const paths = {
  home: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  box: '<path d="m3 7 9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10M7.5 5l9 4"/>',
  bottle: '<path d="M9 3h6v5H9zM8 8h8l3 4v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7zM5 13h14"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>',
  list: '<path d="M9 6h12M9 12h12M9 18h12M3 6h2M3 12h2M3 18h2"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m1-15a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  logout: '<path d="M11 4H5v16h6m4-12 4 4-4 4m4-4H9"/>',
  wallet: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18m-5 5h2"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
const mark = '<svg viewBox="0 0 40 40" fill="none" aria-hidden="true"><path d="M20 4c0 9 7 16 16 16-9 0-16 7-16 16 0-9-7-16-16-16 9 0 16-7 16-16Z" stroke="currentColor"/><path d="M20 11c0 5 4 9 9 9-5 0-9 4-9 9 0-5-4-9-9-9 5 0 9-4 9-9Z" stroke="currentColor"/></svg>';
const escape = value => String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
const scale = 1e6;
const cent = scale / 100;
const purchaseDivisor = BigInt(scale) * BigInt(cent);
const number = new Intl.NumberFormat("it-IT", {useGrouping:"always", maximumFractionDigits:6});
const money = new Intl.NumberFormat("it-IT", {style:"currency", currency:"EUR", useGrouping:"always", maximumFractionDigits:6});
const saleMoney = new Intl.NumberFormat("it-IT", {style:"currency", currency:"EUR", useGrouping:"always", minimumFractionDigits:2, maximumFractionDigits:2});
const saleVatRate = 0.22;
const marginPercent = new Intl.NumberFormat("it-IT", {style:"percent", minimumFractionDigits:2, maximumFractionDigits:2});
const saleNumber = new Intl.NumberFormat("it-IT", {useGrouping:"always", minimumFractionDigits:2, maximumFractionDigits:2});
const format = value => number.format(value / scale);
const euro = value => saleMoney.format(value / scale);
const unitEuro = value => money.format(value / scale);
const shortDate = value => value.split("-").reverse().join("/");
const today = new Intl.DateTimeFormat("sv-SE", {timeZone:"Europe/Rome", dateStyle:"short"});
const usersSection = key => key === "users" || key === "archives";
const accountingSection = key => key === "receipts" || key === "purchases";
let state;
let query = "";
let purchaseDate = "";
let purchaseDateOrder = "descending";
let sortDocumentsByNumber = false;
let articlePerfumeOrder = null;
let navOpen = false;
let notificationTimer;
let balanceHeaderObserver;

function section() {
  const key = location.hash.slice(1);
  if (key === "accounting") return "purchases";
  return Object.hasOwn(sections,key) && (!usersSection(key) || state?.user.role === "admin") ? key : "dashboard";
}
const unit = id => state.units.find(item => item.id === id)?.name ?? "";
const article = id => state.articles.find(item => item.id === id);
const articleLabel = item => item.code ? item.code + " · " + item.name : item.name;
const recipe = id => state.recipes.filter(line => line.perfume === id);
const lineCost = (item,quantity) => (item?.cost ?? 0) * quantity;
const productProfit = item => Math.round(item.price / scale * 100 / (1 + saleVatRate)) / 100 - cost(item.id) / scale;
const cost = id => recipe(id).reduce((total,line) => total + lineCost(article(line.article),line.amount / scale), 0);
const button = (label, action, type = "secondary", symbol = "") => `<button type="button" class="button ${type}" data-action="${action}">${symbol ? icon(symbol) : ""}${label}</button>`;
const brand = `<a class="brand brand-logo" href="#dashboard" aria-label="Nosed · Gestionale di produzione"><img class="nosed-brand-image" src="data:image/webp;base64,UklGRrwKAABXRUJQVlA4WAoAAAAgAAAACgEATwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDggzggAANAtAJ0BKgsBUAA+bSyURiQioiEm054QgA2JZwDTkLnTJnOhobeDnaX0z9If612n/5DldvaDlgvPfePGOyTeIeoF+Pfyz/O723pP+T9AL2S+nf7zwytQ7vVy0/g0eTewJ/If7J6sX9H+1fnT+pfYP/mH9y60P7meyf+3p78ylCvszpZbF0NdDqXgVQgx+yZauLJL310EKWiNugfXbbMBFGRZfx6vkBEuFqOl4Qy0eGy7GvXPmBiu/eyJMaEJ7Si9fcpruXQFtA6NLCk74vIM/xTblR5+fxQixkZWC5Mslv7fMR6kB4En0H9R85kyQrc2/DyCNJBxPXEKEqU0rxWxwiVdfdFrMlQt0hFOlMLqd/gGL9gfHiNo3wc85wy51AOMeikOU1373RECFaWiXuND5LgCDzh72PMZT4YD2T1+sQ7A+kCClkfeWKJearab+tzqAhpRWPQ3u/04MHO4q3yYPSilghiJGT68sRf40f1XtCWDFyMX1WxJwAD+yI/bhKD049J6CAlEhI/F1ATSQcaekj6/tcfAof/f3oFsF3Ou8e9zqzIwdoGbDyvzxoo5HjiuEji8Lxf++eE9Q4LX5tmjrR+bTO5o7A/G/lsHyKvv6Toe+zs7twlPekJ1UGSjMz6YmreBJXcxxxsX1cmf3vJw2L+MV2PrRly+JFKmW/DotJPjCmvv9qG5MSDcSrAM+VobH9nbQAY/u+iYvReov/oONPEd85wKJDlFkgue3pqLFGq+5YIsysbN526Bf1UHokW57kaWQGrwUaDn4lgn+xMPc40ZB5T7FR/P8WrpT1fusHenM7lg5oJ967FDuN1gw5UYHeMbDlBmfzUmDJQLkok0197RG4u7aR26i4Vpbezt5r7ZZsN+AkSAHbgWl2TQ3CfPurvZjZZJDCuH5H+rdDKh5+LaNXn0N9P85uXpQ8w6AlW9SnuKYdgs8lrUjA/ijWhpubdeTSZ9V0hxTc8mWYfTVSRPmz+Y0Utnc3OfanqgPp3/lAGef0JMuA/Qil5bd0T2v4H54KeQmWP3RuFCgnm4l0t6JQOntmf/kM5155SUb8C6pcA0nsiCOH4iLxzXQgy20BCvi/VB629UiTFLBOYpoX49x7vdvKwY+xBGZdf6xYWnjggNpH/5CY8+b2GT0rdYmLY7k7nZvaHmRoWfAPz0RQr4BAiKCne5j7y7Pqh0VsRKSOCyXIMeOzGIIGHj27ltA0Oq7A4FpJwMf3G7tYTPaFua+LE0J3sQi2V87nuX8hkD3eGO33RkZn+i4SmoutW7UfeBK9fY4L9gRhV1B4RDp8N2Ou37foSKFqvfHxNWDa1xskqyjvfywzJClsUMiW9lv0DAqSLWZOgR2wY1sMqDAq5SWnR1qkvJIaaEFBqz+vE6WI41Gh9QYFT2XKrKcQSSGQq1XiCn4lnK3DuWUVwgd09GGL+mmhbztAepQyjVvCoc5BspcsjZnPfwg/8DLVgByF6+eIjVn7AoWAUk7W4fpMLkbkzgI5/JAZDvtaUitpNFVEB5/rzDC0XP/Wz1RWJqwHYZLd9IfgbhW9XAhvVN1+FvDJhOEiqM6CUNX/1aQf9fGr/tRTS7uPm4H+19SkDiYy8Gd9GTF50N24gq0FT3g7IhGdZyPuyi4iF+eTCvQ7L8v70HhcUHuhEi3RAwGU5mH8Dlw4ZU3DI0aA9guex8t4cNuC2gjHwyLPA0QVpgrtT6FHAy2H67hREB9+7cvU3GbodDbP+dI8yWaDjBMMxUZn5s39bTOyIa0qbeDjVowJgH8TgribF2t6+uptXw+MDdqUM/M373q6h7iX29lpF+PveHndeEN5b84c7C1vGQA26A4HK+O22K/qiD6Qgdb3/Cul/VQ+0pkVOYj78h7TAPkxQs44bFhDdKip9aJ3isOSr8G6AAdVAUKGKqpPpy4xRLPznVq+OL/Tiw2jzU9jTHWKGxN81L9rrrcwMxvr8WLeIOX5013YF4f08bnakVyKwReeR4XKjyOYkHu/+1RufBQ52MYwge+xIPRHX8w2CCUR5YWWHtHFugaiIQ17m3VjnEUepJK+LupCB0Q809X4rFgggbtkk6HSLaZHHsYhhhNi+Hk8IbaRTTDWWX6Scio2tN1Szhf2lROCGnsLSFXi0t7s5Dn109OWz95s3tm8nVpRhxd6hRgSgcIvPB6Al4URfIg1RMhyfMSNEdyMlh8NFhj6LSWbVwJ3MzinuPUqUkJdnK62FkGVYonSQAFVE7gHsQczp0Cxxl5CMF6KlIfiqa462hu1Im1h4rz5FBk1B5BnP2ObA7ijpiO8Y5cHFddXIQTE3Df8RtfbGfHFQ27jV5b6O5razmyBkG7/seRM60XRf7PQrB4HC7lbGdwtKoqhZHUGquqo75IiF7jbVSPY/mdJjTAwSbALq+YOPU1PFzzkdKNddgAogCpHgRvzX8wX8tmqTWpLB8GudZL47PtooXYAL9oh6NizNw9Qwpdc4kfglenerMgM4il5i6jQbF2f6JmYdTrQ04WfWgm1aTe936qXXcj76Qvsb8T3v/8mT+kBOD78fBQ82jKYGCJpcO0l1/dneMyoalbI9Q3ZAf18lBtOYjR3tZgItKfKmr/Lsiw8tKMo0860x3Zqk3tE8AU31XsMlCBXgqs3zW3+vpRtjcZHfvUXQFqBh2Jv74kXprcp+qzWONreql+ZG6x7eZZfkDESZroeVd2TO56tVIKf9bldV8eZXwvSrgu9sFlnP4nvwy8fe5ljY2JdH5rltltCSyMrnlBfFubY65qnrHax97uLh8rgCIJ59jYTiPmPnzF62DkKupUnsiJK6wtIgvSAVvi2Vwxt+iVINNkUY2Ge7rIlDIJD+gYyc8direbBns9lp4OhcaDpwlDs0E8Fa/WLUqVvb1CaN42vv3OErGnGNqN9Rs89df7pM9QV3E/57JfJs1gv4L5H7EFTfOdi6e8ufYXuRz/kPuj1jTs5AgrdvirIRU2lvAU+IPJr1klPwqQzxHZROBudkDw/whQqQAAAA=" width="267" height="80" alt="NOSED · The Art of Fragrance"><small>GESTIONALE DI PRODUZIONE</small></a>`;

async function request(path, data) {
  let response;
  try {
    response = await fetch("/api/" + path, data === undefined ? {} : {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(data),
    });
  } catch {
    throw new Error("Connessione non disponibile. Verifica la rete e riprova.");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || "Il servizio non risponde. Riprova.");
    error.status = response.status;
    throw error;
  }
  return payload;
}

function notify(message) {
  notifications.textContent = message;
  notifications.classList.add("visible");
  clearTimeout(notificationTimer);
  notificationTimer = setTimeout(() => notifications.classList.remove("visible"), 3600);
}

async function refresh() {
  try {
    state = await request("state");
    render();
  } catch (error) {
    if (error.status === 401) return renderLogin();
    root.innerHTML = `<main id="main" class="login"><div class="login-card">${brand}<h1>Connessione interrotta</h1><p>${escape(error.message)}</p>${button("Riprova", "refresh", "primary")}</div></main>`;
  }
}

function renderLogin() {
  state = undefined;
  root.innerHTML = `<main id="main" class="login"><div class="login-card">${brand}<h1>Accedi a Nosed</h1>
    <form id="login-form">
      <label>Utente<input name="utente" autocomplete="username" required maxlength="120"></label>
      <label>Password<input type="password" name="password" autocomplete="current-password" required maxlength="256"></label>
      <p class="form-error" role="alert" hidden></p>
      <button class="button primary" type="submit">Accedi ${icon("arrow")}</button>
    </form></div></main>`;
}

function render() {
  const current = section();
  const links = Object.entries(sections).filter(([key]) => key !== "vat_codes" && key !== "purchases" && key !== "equivalents" && key !== "documents" && key !== "equipment" && key !== "archives" && (!usersSection(key) || state.user.role === "admin"))
    .map(([key,[label,symbol]]) => {
      const accounting = key === "receipts";
      const active = current === key || (accounting && accountingSection(current)) || (key === "units" && ["vat_codes","equivalents","documents","equipment"].includes(current)) || (key === "users" && current === "archives");
      const group = ["private-sales","cash","balance","receipts","customers"].includes(key) ? "nav-economic" : ["ecommerce-sales","ecommerce-customers"].includes(key) ? "nav-ecommerce" : "";
      const link = `<a class="${group}" href="#${accounting ? "accounting" : key}" ${active ? 'aria-current="page"' : ""}>${icon(symbol)}${accounting ? "Acquisti-Apporto Soci" : key === "users" ? "Utenti e Archivi" : label}</a>`;
      return link;
    }).join("");
  root.innerHTML = `<div class="shell">
    <aside id="sidebar" class="sidebar ${navOpen ? "open" : ""}">${brand}
      <nav aria-label="Menu principale">${links}</nav>
      <div class="sidebar-footer">
      <a class="button primary sidebar-bbzo" href="https://bbzo-gestionale.onrender.com/" target="_blank" rel="noopener noreferrer">Vai Gestionale BBZO ${icon("arrow")}</a>
      <div class="account"><div class="avatar" aria-hidden="true">${escape(state.user.name.slice(0,1).toUpperCase())}</div>
        <div class="identity"><strong>${escape(state.user.name)}</strong><small>${state.user.role === "admin" ? "Amministratore" : "Operatore"}</small></div>
        ${state.demo ? "" : `<button class="icon-button" data-action="logout" aria-label="Esci">${icon("logout")}</button>`}
      </div>
      </div>
    </aside>
    <main id="main" tabindex="-1"${current === "balance" ? ' class="balance-page"' : current === "purchases" ? ' class="fixed-list-page purchases-page"' : ["perfumes","articles"].includes(current) ? ' class="fixed-list-page"' : ""}>
      <header class="topbar">
        <button class="icon-button menu-button" data-action="menu" aria-label="Menu principale" aria-expanded="${navOpen}" aria-controls="sidebar">${icon(navOpen ? "close" : "menu")}</button>
        <span class="breadcrumb">Nosed <span aria-hidden="true">/</span> ${sections[current][0]}</span>
        ${state.demo ? '<span class="demo-chip">Modalità demo</span>' : ""}
      </header>
      <div class="work" id="work">${current === "dashboard" ? dashboard() : current === "archives" ? archives() : current === "analysis" ? analysisPage() : listing(current)}</div>
    </main></div>`;
  balanceHeaderObserver?.disconnect();
  if (current === "balance") {
    const page = root.querySelector(".balance-page");
    const bar = page.querySelector(".topbar");
    const balance = page.querySelector(".equipment-total");
    const search = page.querySelector(".panel-heading");
    const updateOffsets = () => {
      page.style.setProperty("--balance-topbar", bar.getBoundingClientRect().height + "px");
      page.style.setProperty("--balance-summary", balance.getBoundingClientRect().height + "px");
      page.style.setProperty("--balance-search", search.getBoundingClientRect().height + "px");
    };
    balanceHeaderObserver = new ResizeObserver(updateOffsets);
    [bar,balance,search].forEach(element => balanceHeaderObserver.observe(element));
    updateOffsets();
  }
  updateCount();
  if (current === "archives" && !dialog.open) openArchives();
}

function dashboard() {
  const counts = [["Articoli di base", state.articles.length, "articles", "box"],
    ["Profumi a catalogo", state.perfumes.length, "perfumes", "bottle"],
    ["Movimenti registrati", state.movements.length >= 100 ? "100+" : state.movements.length, "movements", "clock"]];
  return `<section class="hero">
      <div class="hero-content"><p class="eyebrow">NOSED / PRODUZIONE</p><h1>Panoramica</h1>
      <p>Giacenze, distinte base e carichi di produzione.</p>
      </div>
      <a class="button primary hero-site-link" href="https://www.scentora.it/" target="_blank" rel="noopener noreferrer">VAI AL SITO ${icon("arrow")}</a>
    </section>
    <section class="metrics" aria-label="Riepilogo">${counts.map(([label,value,link,symbol]) => `<a class="metric" href="#${link}">
      <span class="metric-icon">${icon(symbol)}</span><span class="metric-label">${label}</span><strong>${value}</strong><span class="metric-arrow">${icon("arrow")}</span>
    </a>`).join("")}</section>
    <section class="panel"><div class="panel-heading"><h2>Ultimi movimenti</h2><a class="text-link" href="#movements">Vedi produzione ${icon("arrow")}</a></div>
    ${table("movements", state.movements.slice(0,5))}</section>`;
}

const settings = {
  balance: ["Registra entrate e uscite e consulta il saldo.", "Nuovo movimento", "balance-movement", "Cerca per descrizione o N.ORD-SHOPI"],
  market: ["Archivia i costi dei fornitori e i documenti del mercato.", "Nuova scheda", "market-record", "Cerca per fornitore o documento"],
  "sponsored-notes": ["Archivia argomenti, descrizioni e note delle sponsorizzate.", "INSERIMENTO NUOVA NOTA", "sponsored-note", "Cerca per argomento, descrizione o note"],
  articles: ["Gestisci codici, costi e disponibilità di magazzino.", "Nuovo articolo", "article", "Cerca per codice, descrizione, fornitore o note"],
  perfumes: ["Consulta il catalogo e configura le distinte base.", "Nuovo profumo", "perfume", "Cerca un profumo"],
  movements: ["Consulta gli ultimi 100 carichi e scarichi di profumi.", "Carica profumo", "produce", "Cerca per profumo, operatore o note"],
  customers: ["Consulta le anagrafiche e i movimenti di apporto dei soci.", "Nuovo socio", "customer", "Cerca per nome, città o telefono"],
  "private-sales": ["Registra le vendite private e i relativi incassi Cash.", "Nuova vendita", "private-sale", "Cerca per cliente o note"],
  cash: ["Entrate e uscite della Cassa Cash.", "Nuovo Movimento", "cash-withdrawal", "Cerca per cliente o note"],
  clients: ["Gestisci le anagrafiche clienti.", "Nuovo cliente", "client", "Cerca per nome, città o telefono"],
  suppliers: ["Consulta le anagrafiche e i movimenti di spesa.", "Nuovo fornitore", "supplier", "Cerca per nome, città, nazione o telefono"],
  receipts: ["Registra gli apporti dei soci e le relative uscite in Bilancio.", "Nuovo Apporto", "receipt", "Cerca per cliente, descrizione o note"],
  purchases: ["Registra gli acquisti dai fornitori e aggiorna la giacenza degli articoli.", "Nuovo acquisto", "purchase", "Cerca per numero documento, fornitore, articolo o note"],
  "ecommerce-sales": ["Consulta gli ordini e il dettaglio delle vendite Shopify.", "", "", "Cerca per numero ordine o cliente"],
  "ecommerce-customers": ["Consulta i clienti Shopify e il loro storico acquisti.", "", "", "Cerca per nome, email o telefono"],
  equipment: ["Consulta gli attrezzi per la produzione.", "Nuovo attrezzo", "equipment", "Cerca per descrizione, fornitore o note"],
  documents: ["Documenti registrati negli acquisti, con data e fornitore.", "", "", "Cerca per numero documento o fornitore"],
  equivalents: ["Corrispondenze tra codici, equivalenze e profumi Nosed.", "", "", "Cerca per codice, equivalenza o profumo"],
  vat_codes: ["Gestisci le aliquote IVA disponibili nelle schede.", "Nuovo codice IVA", "vat-code", "Cerca un codice IVA"],
  units: ["Unità di misura disponibili nelle schede.", "Nuova unità", "unit", "Cerca un’unità"],
  users: ["Gestisci gli account e i ruoli di accesso.", "Nuovo utente", "user", "Cerca un utente"],
};

function usersTabs(current) {
  return `<nav class="accounting-nav" aria-label="Utenti">${["users","archives"].map(key =>
    `<a href="#${key}" ${key === current ? 'aria-current="page"' : ""}>${sections[key][0]}</a>`).join("")}</nav>`;
}

function archives() {
  return `<div class="page-heading"><div><h1>Gestione Archivi</h1>
    </div></div>${usersTabs("archives")}
    <div class="empty">${button("Apri finestra di backup","open-archives","primary")}</div>`;
}

function openArchives() {
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Gestione Archivi</h2>
    <button type="button" class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
    <div class="empty"><p>Scarica una copia degli archivi e della Tabella Equivalenze.</p>
    <a class="button primary" href="/api/backup" download>Esegui Backup</a></div>`;
  dialog.showModal();
}


function analysisPage() {
  return `<div class="page-heading"><h1>Analisi Costo</h1></div>
    <section class="panel cost-analysis">
      <div class="analysis-toolbar">
        ${select("Profumo","analysis-perfume",options(state.perfumes),false)}
        <div id="analysis-identity" class="analysis-identity" hidden></div>
        <button class="button recipe-button" type="button" data-action="print-page" disabled>STAMPA</button>
      </div>
      <div id="analysis-detail"></div>
    </section>`;
}

function analysisMetricValues(perfume, net, total) {
  const profit = net - total / scale;
  return [
    ["Prezzo vendita IVATO",saleMoney.format(perfume.price / scale)],
    ["Prezzo vendita imponibile",net === null ? "—" : saleMoney.format(net)],
    ["Costo totale distinta Imponibile",euro(total)],
    ["Margine %",net > 0 ? marginPercent.format(profit / net) : "—"],
    ["Margine valore Imponibile",net === null ? "—" : saleMoney.format(profit)],
  ];
}

function analysisMetrics(perfume, net, total, editable = false) {
  return `<dl class="analysis-metrics"${editable ? ' id="analysis-base-metrics"' : ""}>${analysisMetricValues(perfume,net,total).map(([label,value],index) =>
    editable && index === 0
      ? `<div><dt><label for="scenario-price">Prezzo vendita simulato (€)</label></dt>
        <dd><input id="scenario-price" inputmode="decimal" maxlength="14" value="${(perfume.price / scale).toFixed(2).replace(".",",")}"></dd></div>`
      : `<div><dt>${label}</dt><dd>${value}</dd></div>`).join("")}</dl>`;
}

function showAnalysis(selectField) {
  const detail = document.querySelector("#analysis-detail");
  const perfume = state.perfumes.find(item => item.id === Number(selectField.value));
  const printButton = selectField.closest(".analysis-toolbar").querySelector("button");
  const identity = document.querySelector("#analysis-identity");
  identity.hidden = !perfume;
  identity.innerHTML = "";
  printButton.disabled = !perfume;
  if (!perfume) {
    detail.innerHTML = "";
    return;
  }
  const net = Math.round(perfume.price / scale * 100 / (1 + saleVatRate)) / 100;
  const base = cost(perfume.id);
  const equivalents = [...new Set((state.equivalents ?? [])
    .filter(entry => equivalenceKey(entry.name) === equivalenceKey(perfume.name))
    .map(entry => entry.description).filter(Boolean))];
  identity.innerHTML = `${perfume.has_photo ? `<div class="analysis-photo">${perfumePhoto(perfume)}</div>` : ""}
    <div class="analysis-equivalence"><strong>Equivalenza</strong><span>${escape(equivalents.join(" · ") || "—")}</span></div>`;
  detail.innerHTML = `${analysisMetrics(perfume,net,base,true)}
    <h2>Distinta Art.</h2>
    <div class="table-wrap" tabindex="0" role="region" aria-label="Distinta Art.">
    <table><thead><tr>${["Articolo","Quantità","Costo unitario Imponibile","Costo totale Imponibile"].map(label =>
      `<th scope="col">${label}</th>`).join("")}</tr></thead><tbody>
      ${recipe(perfume.id).map(line => {
        const item = article(line.article);
        return `<tr>${cell("Articolo",escape(item ? articleLabel(item) : "Articolo archiviato"))}
          ${cell("Quantità",escape(format(line.amount) + (item ? " " + unit(item.unit) : "")))}
          ${cell("Costo unitario Imponibile",unitEuro(item?.cost ?? 0),"numeric")}
          ${cell("Costo totale Imponibile",euro(lineCost(item,line.amount / scale)),"numeric")}</tr>`;
      }).join("")}
      ${[1,2,3].map(index => `<tr class="analysis-extra"><td colspan="3">
        <input aria-label="Articolo aggiuntivo ${index}" placeholder="Articolo aggiuntivo" maxlength="120"></td>
        <td><input data-money-input data-extra-cost aria-label="Costo aggiuntivo ${index} Imponibile (€)" placeholder="Imponibile €" inputmode="decimal" maxlength="18"></td></tr>`).join("")}
    </tbody></table></div>
    <h2>Risultato con costi aggiuntivi</h2>
    <div id="analysis-result" aria-live="polite"></div>
    <div class="actions scenario-library">
      <label>Simulazioni salvate<select id="scenario-picker"></select></label>
      <label>Nome simulazione<input id="scenario-name" maxlength="80"></label>
      <button type="button" class="button recipe-button" id="scenario-save">Salva simulazione</button>
    </div>`;
  const result = detail.querySelector("#analysis-result");
  const fields = [...detail.querySelectorAll("[data-extra-cost]")];
  const labels = [...detail.querySelectorAll(".analysis-extra td:first-child input")];
  const priceField = detail.querySelector("#scenario-price");
  const baseMetrics = [...detail.querySelectorAll("#analysis-base-metrics dd")].slice(1);
  const picker = detail.querySelector("#scenario-picker");
  const name = detail.querySelector("#scenario-name");
  const save = detail.querySelector("#scenario-save");
  const scenarios = () => state.scenarios.filter(item => item.perfume_id === perfume.id);
  picker.innerHTML = options(scenarios());
  let saving = false;
  picker.addEventListener("change", () => {
    const entry = scenarios().find(item => item.id === Number(picker.value));
    if (!entry) return;
    const extras = JSON.parse(entry.extras);
    name.value = entry.name;
    priceField.value = (entry.price / scale).toFixed(2).replace(".",",");
    fields.forEach((field,index) => {
      field.value = extras[index].cost == null ? "" : String(extras[index].cost / scale).replace(".",",");
      labels[index].value = extras[index].label;
    });
    update();
  });
  save.addEventListener("click", async () => {
    const scenarioName = name.value.trim();
    if (scenarios().some(item => item.name.toLowerCase() === scenarioName.toLowerCase())
      && !window.confirm("Aggiornare la simulazione già salvata con questo nome?")) return;
    saving = true;
    update();
    try {
      const {scenarios: saved} = await request("cost-scenario",{
        perfume:perfume.id, name:scenarioName, price:priceField.value.trim(),
        extras:fields.map((field,index) => ({label:labels[index].value,cost:field.value.trim()})),
      });
      state.scenarios = saved;
      if (!picker.isConnected) return;
      picker.innerHTML = options(scenarios(),scenarios().find(item => item.name === scenarioName)?.id);
      notify("Simulazione salvata.");
    } catch (error) { notify(error.message); }
    finally { saving = false; update(); }
  });
  const update = () => {
    let total = base;
    const validPrice = /^\d{1,9}(?:[.,]\d{1,2})?$/.test(priceField.value.trim());
    const price = Math.round(Number(priceField.value.replace(",",".")) * scale);
    const simulationNet = Math.round(price / scale * 100 / (1 + saleVatRate)) / 100;
    const simulated = {...perfume,price};
    analysisMetricValues(simulated,validPrice ? simulationNet : null,base).slice(1)
      .forEach(([,value],index) => { baseMetrics[index].textContent = value; });
    let invalid = !validPrice;
    priceField.setAttribute("aria-invalid",String(!validPrice));
    for (const field of fields) {
      const value = field.value.trim();
      const valid = !value || /^\d{1,9}(?:[.,]\d{1,6})?$/.test(value);
      field.setAttribute("aria-invalid",String(!valid));
      invalid ||= !valid;
      if (valid && value) total += Math.round(Number(value.replace(",",".")) * scale);
    }
    printButton.disabled = invalid;
    save.disabled = saving || invalid || !name.value.trim();
    result.innerHTML = invalid ? '<p class="form-error">Verifica il prezzo e i costi in euro.</p>'
      : analysisMetrics(simulated,simulationNet,total);
  };
  for (const field of [...fields,priceField,name]) field.addEventListener("input",update);
  update();
}


function printableCopy(source) {
  const copy = source.cloneNode(true);
  const controls = copy.querySelectorAll("input,select,textarea,output");
  source.querySelectorAll("input,select,textarea,output").forEach((field,index) => {
    const value = document.createElement("span");
    value.className = "print-value";
    value.textContent = field.type === "password" || field.type === "search" ? ""
      : field.tagName === "SELECT" ? field.selectedOptions[0]?.textContent ?? "" : field.value;
    controls[index].replaceWith(value);
  });
  copy.querySelectorAll(".analysis-extra").forEach(row => {
    if (!row.textContent.trim()) row.remove();
    else {
      const cost = row.lastElementChild.querySelector(".print-value");
      if (cost.textContent.trim()) cost.textContent = euro(Number(cost.textContent.replace(",",".")) * scale);
    }
  });
  copy.querySelectorAll("td,th").forEach(cell => {
    const link = cell.querySelector('button[data-action^="ledger:"],button[data-action^="supplier-totals"],button[data-action="sort-purchase-date"],button[data-action="sort-document-number"],button[data-action="sort-article-perfume"],button[data-action^="purchase-document:"],button[data-action^="article-history:"],button[data-action^="ecommerce-order:"],button[data-action^="ecommerce-customer:"]');
    if (link) link.replaceWith(document.createTextNode(link.textContent));
  });
  copy.querySelectorAll("button,[hidden],.form-error,.scenario-library,.photo-controls").forEach(node => node.remove());
  copy.querySelectorAll('th,td[data-label="Azioni"],td[data-label="Contabile"]').forEach(node => {
    if (node.tagName === "TD" || ["Azioni","Contabile"].includes(node.textContent.trim())) node.remove();
  });
  copy.querySelectorAll("label").forEach(label => {
    if (!label.querySelector(".print-value")?.textContent.trim()) label.remove();
  });
  return copy;
}

function printReport(fromDialog) {
  const key = section();
  const source = fromDialog ? dialog.querySelector(".dialog-content")
    : document.querySelector(key === "analysis" ? ".cost-analysis" : key === "dashboard" ? "#work" : "#results");
  if (!source || source.querySelector('[role="status"]:only-child')?.textContent === "Caricamento movimenti…") return;
  const report = document.createElement("article");
  report.className = "print-report";
  if (!fromDialog && ["articles","purchases"].includes(key)) report.classList.add("print-wide");
  const title = document.createElement("h1");
  title.textContent = fromDialog ? dialog.querySelector("#dialog-title").textContent : sections[key][0];
  const brand = document.createElement("p");
  brand.textContent = "NOSED";
  brand.className = "print-brand";
  const content = printableCopy(source);
  content.querySelectorAll(".hero,.panel-heading").forEach(node => node.remove());
  if (key === "dashboard" && !fromDialog) {
    const heading = document.createElement("h2");
    heading.textContent = "Ultimi movimenti";
    content.querySelector(".panel")?.prepend(heading);
  }
  report.append(brand,title,content);
  if (!fromDialog && key === "articles") {
    const footer = document.createElement("p");
    footer.className = "purchase-search-total";
    const label = document.createElement("strong");
    label.textContent = "Valore totale di magazzino · " + totalStockMoney();
    footer.append(label);
    report.append(footer);
  }
  const total = !fromDialog && document.querySelector("#purchase-search-total:not([hidden]),#equipment-total");
  if (total) report.append(printableCopy(total));
  document.querySelector("body > .print-report")?.remove();
  document.body.append(report);
  window.addEventListener("afterprint", () => report.remove(), {once: true});
  window.print();
}

const stockValue = item => BigInt(item.cost) * BigInt(item.stock);

function stockMoney(value, divisor = purchaseDivisor) {
  const cents = (value + divisor / 2n) / divisor;
  return saleMoney.formatToParts(cents / 100n).map(part =>
    part.type === "fraction" ? String(cents % 100n).padStart(2,"0") : part.value).join("");
}

function perfumeStockCost(item) {
  return recipe(item.id).reduce((sum,line) => sum + BigInt(article(line.article)?.cost ?? 0) * BigInt(line.amount),0n) * BigInt(item.stock);
}

function totalStockMoney() {
  return stockMoney(state.articles.reduce((sum,item) => sum + stockValue(item),0n));
}


function capacityStep(current, divisor) {
  if (divisor === 0n) return current;
  return capacityStep(divisor,current % divisor);
}


const cardFields = [["display_name","Nome nella scheda"],["tagline","Frase di presentazione"],["concentration","Concentrazione"],["gender","Destinatari"],["size","Formato"],["top","Note di testa"],["heart","Note di cuore"],["base","Note di fondo"],["character","Carattere"],["reference","Fragranza di riferimento"]];
function perfumeCardData(id){const row=(state.perfume_cards||[]).find(c=>c.perfume_id===id);return row?JSON.parse(row.contents):{}}
function viewPerfumeCard(id){const item=state.perfumes.find(p=>p.id===id);if(!item)return;const c=perfumeCardData(id);dialog.innerHTML=`<div class="dialog-heading"><h2 id="dialog-title">Scheda Profumo</h2>${button("Chiudi","close")}</div><div class="dialog-content"><article class="fragrance-card"><div class="fragrance-picture">${item.has_photo?perfumePhoto(item):'<div class="fragrance-monogram">N</div>'}</div><div class="fragrance-copy"><p class="fragrance-brand">NOSED</p><h2>${escape(c.display_name||item.name)}</h2><p class="fragrance-tagline">${escape(c.tagline)}</p><p class="fragrance-specs">${[c.concentration,c.gender,c.size].filter(Boolean).map(escape).join(' · ')}</p><p>${escape(c.description)}</p><dl>${[["Testa",c.top],["Cuore",c.heart],["Fondo",c.base]].map(([label,value])=>value?`<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`:'').join('')}</dl><p class="fragrance-character">${escape(c.character)}</p>${c.reference?`<p class="fragrance-reference">Fragranza di riferimento<br><strong>${escape(c.reference)}</strong></p>`:''}${Object.keys(c).length?'':'<p>Inserisci i contenuti della scheda per completare questa anteprima.</p>'}</div></article></div><div class="dialog-actions">${button("Torna al prodotto",`perfume:${id}`,"secondary")}${button("Inserisci / Modifica",`edit-perfume-card:${id}`,"secondary")}${button("STAMPA","print-dialog","recipe-button")}</div>`;if(!dialog.open)dialog.showModal()}
function fillCardExample(){const example={display_name:"After Hours",tagline:"Il calore del cognac, la dolcezza delle spezie.",concentration:"Eau de Parfum",gender:"Unisex",size:"50 ml",description:"Una fragranza calda e avvolgente: il carattere del cognac incontra un cuore speziato e un fondo morbido e goloso.",top:"Cognac",heart:"Cannella, fava tonka, quercia",base:"Pralina, vaniglia, sandalo",character:"Caldo · Speziato · Goloso · Avvolgente",reference:"Angels’ Share — By Kilian"};for(const [key,value] of Object.entries(example))dialog.querySelector(`[name="${key}"]`).value=value}

function perfumePhoto(item) {
  return item.has_photo
    ? `<img src="/api/perfumes/${item.id}/photo${item.photo_revision ? "?v=" + item.photo_revision : ""}" alt="${escape(item.name)}">`
    : mark;
}

function photoControls(item) {
  return `<section class="perfume-photo-editor" data-photo-editor="${item.id}">
    ${item.has_photo ? `<button type="button" class="perfume-photo-preview photo-zoom-trigger" data-action="zoom-perfume-photo:${item.id}" aria-label="Ingrandisci foto di ${escape(item.name)}" title="Ingrandisci foto">${perfumePhoto(item)}</button>`
      : `<div class="perfume-photo-preview">${perfumePhoto(item)}</div>`}
    <div class="photo-controls">
      <label class="photo-picker">${item.has_photo ? "Sostituisci foto" : "Carica foto"}
        <input type="file" class="perfume-photo-input" accept="image/jpeg,image/png,image/webp"></label>
      ${item.has_photo ? button("Rimuovi foto","remove-perfume-photo","secondary") : ""}
    </div>
  </section>`;
}

function zoomPerfumePhoto(id) {
  const item = state.perfumes.find(perfume => perfume.id === id);
  if (!item?.has_photo) return;
  const viewer = document.createElement("dialog");
  viewer.className = "photo-viewer";
  viewer.setAttribute("aria-label","Foto di " + item.name);
  viewer.innerHTML = `<button type="button" class="icon-button photo-viewer-close" aria-label="Chiudi foto" autofocus>${icon("close")}</button>${perfumePhoto(item)}`;
  viewer.querySelector("button").addEventListener("click",() => viewer.close());
  viewer.addEventListener("click",event => {
    if (event.target === viewer) viewer.close();
  });
  viewer.addEventListener("close",() => viewer.remove(),{once:true});
  document.body.append(viewer);
  viewer.showModal();
}

function openPerfumePhoto(id) {
  const item = state.perfumes.find(perfume => perfume.id === id);
  if (!item) return;
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Foto · ${escape(item.name)}</h2>
    <button type="button" class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
    <div class="dialog-content photo-gallery">${photoControls(item)}</div>
    <div class="dialog-actions">${button("Chiudi","close")}</div>`;
  dialog.showModal();
}

async function jpegFromFile(file) {
  if (!["image/jpeg","image/png","image/webp"].includes(file.type) || file.size > 20 * 1024 * 1024) {
    throw new Error("Scegli una foto JPG, PNG o WebP fino a 20 MB.");
  }
  const bitmap = await createImageBitmap(file);
  try {
    const ratio = Math.min(1,640 / Math.max(bitmap.width,bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1,Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1,Math.round(bitmap.height * ratio));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    for (const quality of [0.82,0.65,0.45]) {
      const photo = canvas.toDataURL("image/jpeg",quality).split(",")[1];
      if (photo && photo.length <= 400000) return photo;
    }
    throw new Error("La foto è troppo grande dopo la compressione.");
  } finally {
    bitmap.close();
  }
}

async function updatePerfumePhoto(container,file) {
  const id = Number(container.dataset.photoEditor);
  const item = state.perfumes.find(perfume => perfume.id === id);
  if (!item) return;
  const controls = [...container.querySelectorAll("button,input")];
  controls.forEach(control => { control.disabled = true; });
  try {
    const photo = file ? await jpegFromFile(file) : null;
    await request("perfume-photo",{id,photo});
    item.has_photo = Boolean(file);
    item.photo_revision = Date.now();
    document.querySelectorAll(`[data-photo-editor="${id}"]`).forEach(editor => {
      editor.outerHTML = photoControls(item);
    });
    const thumbnail = root.querySelector(`[data-action="perfume-photo:${id}"]`);
    if (thumbnail) thumbnail.innerHTML = perfumePhoto(item);
    notify(file ? "Foto salvata." : "Foto rimossa.");
  } catch (error) {
    notify(error.message || "Impossibile leggere la foto.");
  } finally {
    controls.forEach(control => { control.disabled = false; });
    container.querySelector("input").value = "";
  }
}

function openProductionCapacity(id) {
  const perfume = state.perfumes.find(item => item.id === id);
  if (!perfume) return;
  const lines = recipe(id).map(line => ({...line,item:article(line.article)}));
  const precision = BigInt(scale);
  let maximum = null;
  let step = 1n;
  for (const line of lines) {
    const available = BigInt(line.item?.stock ?? 0) / BigInt(line.amount);
    maximum = maximum === null || available < maximum ? available : maximum;
    if (unit(line.item?.unit).toLowerCase() === "pz.") {
      const multiple = precision / capacityStep(precision,BigInt(line.amount));
      step = step / capacityStep(step,multiple) * multiple;
    }
  }
  const producible = maximum === null ? 0n : maximum / step * step;
  const limiting = lines.filter(line => BigInt(line.item?.stock ?? 0) / BigInt(line.amount) === maximum);
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Producibilità · ${escape(perfume.name)}</h2>
    <button type="button" class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
    <div class="dialog-content">${lines.length ? `<p><strong>Quantità intera producibile · ${number.format(producible)}</strong></p>
      <p>Componenti limitanti · ${limiting.map(line => escape(line.item ? articleLabel(line.item) : "Articolo non disponibile")).join(", ")}</p>
      ${step > 1n ? `<p>Quantità compatibili con la distinta in multipli di ${number.format(step)}.</p>` : ""}
      <label>Quantità da produrre<input id="capacity-target" type="number" min="1" max="1000000000" step="1"></label>
      <div id="capacity-shortage" aria-live="polite"></div>` : "<p>Completa la distinta base per calcolare la producibilità.</p>"}</div>
    <div class="dialog-actions">${button("Chiudi","close")}</div>`;
  dialog.showModal();
  const field = dialog.querySelector("#capacity-target");
  if (!field) return;
  field.addEventListener("input", () => {
    const result = dialog.querySelector("#capacity-shortage");
    const quantity = Number(field.value);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1e9) {
      result.textContent = field.value ? "Inserisci una quantità intera valida." : "";
      return;
    }
    const missing = lines.map(line => ({
      item:line.item, amount:BigInt(line.amount) * BigInt(quantity) - BigInt(line.item?.stock ?? 0),
    })).filter(line => line.amount > 0n);
    const compatible = BigInt(quantity) % step === 0n;
    result.innerHTML = `${!compatible ? "<p>Quantità incompatibile con i multipli della distinta.</p>" : ""}
      ${missing.length ? `<p><strong>Componenti mancanti</strong></p><ul>${missing.map(line =>
        `<li>${escape(line.item ? articleLabel(line.item) : "Articolo non disponibile")} · ${format(Number(line.amount))} ${escape(unit(line.item?.unit))}</li>`).join("")}</ul>`
        : "<p>Giacenze sufficienti per la quantità indicata.</p>"}`;
  });
}

async function openArticleHistory(id) {
  const item = article(id);
  if (!item) return;
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Storico giacenza · ${escape(articleLabel(item))}</h2>
    <button type="button" class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
    <div class="dialog-content"><p role="status">Caricamento movimenti…</p></div>
    <div class="dialog-actions">${button("STAMPA","print-dialog","recipe-button")}${button("Chiudi","close")}</div>`;
  const content = dialog.querySelector(".dialog-content");
  dialog.showModal();
  try {
    const {entries} = await request(`articles/${id}/history`);
    if (!dialog.open || !content.isConnected) return;
    content.innerHTML = `<p>Giacenza attuale · <strong>${format(item.stock)} ${escape(unit(item.unit))}</strong></p>
      ${entries.length ? `<div class="table-wrap" tabindex="0" role="region" aria-label="Storico giacenza">
        <table><thead><tr>${["Data","Movimento","NUM. DOC","Variazione","Giacenza"].map(label => `<th scope="col">${label}</th>`).join("")}</tr></thead>
        <tbody>${entries.map(row => `<tr>${cell("Data",shortDate(row.day))}${cell("Movimento",escape(row.action))}
          ${cell("NUM. DOC",escape(row.document))}
          ${cell("Variazione",row.delta == null ? "—" : (row.delta > 0 ? "+" : "") + format(row.delta),"numeric")}
          ${cell("Giacenza",row.balance == null ? "—" : format(row.balance),"numeric")}</tr>`).join("")}</tbody></table>
      </div>` : "<p>Nessun movimento registrato.</p>"}`;
  } catch (error) {
    if (dialog.open && content.isConnected) content.innerHTML = `<p class="form-error" role="alert">${escape(error.message)}</p>`;
  }
}

function ecommerceMoney(amount,currency) {
  if (amount == null) return "—";
  return new Intl.NumberFormat("it-IT",{style:"currency",currency}).format(amount / scale);
}

function ecommerceSpent(orders) {
  const totals = new Map();
  for (const order of orders) {
    if (order.paid == null || order.refunded == null) continue;
    totals.set(order.currency,(totals.get(order.currency) ?? 0) + order.paid - order.refunded);
  }
  return [...totals].map(([currency,amount]) => ecommerceMoney(amount,currency)).join(" · ") || "—";
}

const ecommercePayment = value => ({PAID:"Pagato",PENDING:"In attesa",AUTHORIZED:"Autorizzato",PARTIALLY_PAID:"Parzialmente pagato",PARTIALLY_REFUNDED:"Parzialmente rimborsato",REFUNDED:"Rimborsato",VOIDED:"Annullato",EXPIRED:"Scaduto"}[value] || value);
const ecommerceStatus = order => order.cancelled_at ? "Annullato" : order.test ? "Test" : ({FULFILLED:"Evaso",UNFULFILLED:"Da evadere",PARTIALLY_FULFILLED:"Parzialmente evaso",FULFILLMENT_NOT_REQUIRED:"Evasione non richiesta"}[order.fulfillment_status] || order.fulfillment_status || "—");

function ecommerceOrderCells(item) {
  return cell("Ordine",button(escape(item.number),`ecommerce-order:${item.id}`,"inline text-link"))
    + cell("Data",shortDate(item.occurred_on))
    + cell("Cliente",escape(item.customer_name || item.customer_email || "—"))
    + cell("Pagamento",escape(ecommercePayment(item.payment_status)))
    + cell("Stato",escape(ecommerceStatus(item)))
    + cell("Totale ordine",ecommerceMoney(item.total,item.currency),"numeric")
    + cell("Azioni",item.balance_movement_id ? '<span class="stock">Passato</span>'
      : item.cancelled_at || item.test || item.total <= 0 ? "—"
      : button("PASSA",`pass-ecommerce:${item.id}`,"inline recipe-button"),"row-actions");
}

function ecommerceDialog(title,content,back = "") {
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">${escape(title)}</h2>
    <button type="button" class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
    <div class="dialog-content">${content}</div>
    <div class="dialog-actions">${back}${button("STAMPA","print-dialog","recipe-button")}${button("Chiudi","close")}</div>`;
  if (!dialog.open) dialog.showModal();
}

function openEcommerceOrder(id, editing = false) {
  const order = state["ecommerce-sales"].find(item => item.id === id);
  if (!order) return;
  const lines = state["ecommerce-lines"].filter(item => item.order_id === id);
  const money = value => ecommerceMoney(value,order.currency);
  const fromCustomer = dialog.open && dialog.querySelector("[data-ecommerce-customer]");
  ecommerceDialog("Ordine " + order.number,`<p>${shortDate(order.occurred_on)} · ${escape(order.customer_name || order.customer_email || "Cliente non associato")} · ${escape(ecommercePayment(order.payment_status))} · ${escape(ecommerceStatus(order))}</p>
    <div class="table-wrap" tabindex="0" role="region" aria-label="Prodotti dell’ordine">
      <table><thead><tr><th scope="col">Profumo</th><th scope="col">SKU</th><th scope="col">Quantità ordinata</th><th scope="col">Quantità attuale</th><th scope="col">Prezzo unitario</th><th scope="col">Totale riga Shopify</th></tr></thead>
      <tbody>${lines.map(item => `<tr>${cell("Profumo",escape(item.name))}${cell("SKU",escape(item.sku))}
        ${cell("Quantità ordinata",number.format(item.quantity),"numeric")}${cell("Quantità attuale",number.format(item.current_quantity ?? item.quantity),"numeric")}${cell("Prezzo unitario",money(item.unit_price),"numeric")}
        ${cell("Totale riga",money(item.total),"numeric")}</tr>`).join("")}</tbody></table>
    </div>
    <dl class="analysis-metrics">${[["Totale ordine",order.total],["Subtotale prodotti",order.subtotal],["Incassato",order.paid],["Rimborsato",order.refunded],
      ["Sconti",order.discount],["Spedizione",order.shipping],["IVA",order.taxes]].map(([label,value]) =>
      `<div><dt>${label}</dt><dd>${money(value)}</dd></div>`).join("")}</dl>`,
    fromCustomer ? button("Torna al cliente",`ecommerce-customer:${fromCustomer.dataset.ecommerceCustomer}`) : "");
  if (!order.cancelled_at && !order.test) {
    const optionList = (value, choices, label) => (choices.some(([key]) => key === value) ? "" : `<option value="${escape(value)}" selected>${escape(label)}</option>`)
      + choices.map(([key,text]) => `<option value="${key}" ${key === value ? "selected" : ""}>${text}</option>`).join("");
    const controls = document.createElement("div");
    controls.className = "ecommerce-order-status";
    controls.innerHTML = `<label>Pagamento<select name="order_payment" ${editing ? "" : "disabled"}>${optionList(order.payment_status,[["PAID","Pagato"],["PENDING","In Attesa"]],ecommercePayment(order.payment_status))}</select></label>
      <label>Evasione<select name="order_fulfillment" ${editing ? "" : "disabled"}>${optionList(order.fulfillment_status,[["UNFULFILLED","Da Evadere"],["FULFILLED","Evaso"]],ecommerceStatus(order))}</select></label>`;
    dialog.querySelector(".dialog-heading").insertBefore(controls,dialog.querySelector(".dialog-heading .icon-button"));
    const actions = dialog.querySelector(".dialog-actions");
    actions.insertAdjacentHTML("afterbegin",`${button("MODIFICA",`edit-ecommerce-order:${id}`,"recipe-button")}<button class="button primary" type="button" data-action="save-ecommerce-order:${id}" data-revision="${order.local_revision}" ${editing ? "" : "disabled"}>SALVA</button>`);
    if (editing) controls.querySelector("select").focus();
    dialog.querySelector(".dialog-content").insertAdjacentHTML("beforeend",'<p class="ecommerce-local-note">Gli stati sono gestiti nel gestionale; Shopify conserva i propri stati. Gli importi incassati restano quelli ricevuti da Shopify.</p>');
  }
}

function ecommerceSummary(orders) {
  const active = orders.filter(order => !order.cancelled_at && !order.test);
  const paid = active.filter(order => order.payment_status === "PAID").length;
  const pending = active.filter(order => ["PENDING","AUTHORIZED","PARTIALLY_PAID"].includes(order.payment_status)).length;
  const fulfilled = active.filter(order => order.fulfillment_status === "FULFILLED").length;
  const awaiting = active.filter(order => !["FULFILLED","FULFILLMENT_NOT_REQUIRED"].includes(order.fulfillment_status)).length;
  const total = orders.filter(order => !order.test && order.currency === "EUR").reduce((sum,order) => sum + BigInt(order.total),0n);
  return `<div class="ecommerce-summary-group"><span>N.Pagati <strong>${number.format(paid)}</strong></span><span>N. In attesa Pag. <strong>${number.format(pending)}</strong></span></div>
    <div class="ecommerce-summary-group"><span>N. Da Evadere <strong>${number.format(awaiting)}</strong></span><span>N. Evasi <strong>${number.format(fulfilled)}</strong></span></div>
    <div class="ecommerce-summary-group"><span>Totale Ordini € <strong>${stockMoney(total * BigInt(scale))}</strong></span></div>`;
}

function openEcommerceCustomer(id) {
  const customer = state["ecommerce-customers"].find(item => item.id === id);
  if (!customer) return;
  const orders = state["ecommerce-sales"].filter(order => order.customer_id === id);
  ecommerceDialog("Cliente · " + (customer.name || customer.email || "Shopify"),`<div data-ecommerce-customer="${id}">
    <p>${escape([customer.email,customer.phone].filter(Boolean).join(" · "))}</p>
    <p>${escape([customer.address,customer.zip,customer.city,customer.province,customer.country].filter(Boolean).join(" · "))}</p>
    <p><strong>Totale speso · ${escape(ecommerceSpent(orders))}</strong></p>
    ${orders.length ? `<div class="table-wrap" tabindex="0" role="region" aria-label="Ordini del cliente">
      <table><thead><tr><th scope="col">Ordine</th><th scope="col">Data</th><th scope="col">Cliente</th><th scope="col">Pagamento</th><th scope="col">Stato</th><th scope="col">Totale ordine</th><th scope="col">Azioni</th></tr></thead>
      <tbody>${orders.map(order => `<tr>${ecommerceOrderCells(order)}</tr>`).join("")}</tbody></table>
    </div>` : "<p>Nessun ordine collegato.</p>"}</div>`);
}

function openPurchaseDocument(id) {
  const entry = state.documents.find(item => item.id === id);
  if (!entry) return;
  const lines = state.accounting.filter(item => item.kind === "supplier" && item.document_id === id);
  const total = lines.reduce((sum,item) => sum + BigInt(item.amount),0n);
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Documento ${escape(entry.document_number)}</h2>
    <button type="button" class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
    <div class="dialog-content">
      <p><strong>${escape(entry.contact)}</strong> · ${shortDate(entry.occurred_on)}</p>
      <div class="table-wrap" tabindex="0" role="region" aria-label="Articoli del documento">
        <table class="document-detail-table"><thead><tr>${["Articolo","Quantità","Costo unitario Imponibile","Totale","Note"].map(label =>
          `<th scope="col">${label}</th>`).join("")}</tr></thead>
          <tbody>${lines.map(item => `<tr>${cell("Articolo",escape(item.description))}
            ${cell("Quantità",format(item.quantity) + " " + escape(item.unit),"numeric")}
            ${cell("Costo unitario Imponibile",unitEuro(item.unit_cost),"numeric")}
            ${cell("Totale",euro(item.amount),"numeric")}
            ${cell("Note",escape(item.notes),"notes-cell")}</tr>`).join("")}</tbody>
          <tfoot><tr><th scope="row" colspan="3">Totale documento</th>
            ${cell("Totale",stockMoney(total * BigInt(scale)),"numeric")}<td></td></tr></tfoot>
        </table>
      </div>
    </div>
    <div class="dialog-actions">${button("STAMPA","print-dialog","recipe-button")}${button("Chiudi","close")}</div>`;
  dialog.showModal();
}

function openSupplierTotals(id) {
  const suppliers = id ? state.suppliers.filter(supplier => supplier.id === id) : state.suppliers;
  const totals = new Map();
  for (const item of state.accounting) {
    if (item.kind !== "supplier") continue;
    totals.set(item.contact_id,(totals.get(item.contact_id) ?? 0n) + BigInt(item.amount));
  }
  const equipmentTotals = new Map();
  for (const item of state.equipment) {
    equipmentTotals.set(item.supplier_id,(equipmentTotals.get(item.supplier_id) ?? 0n) + BigInt(item.amount));
  }
  const total = suppliers.reduce((sum,supplier) =>
    sum + (totals.get(supplier.id) ?? 0n) + (equipmentTotals.get(supplier.id) ?? 0n),0n);
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Acquisti per fornitore</h2>
    <button type="button" class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
    <div class="dialog-content">${suppliers.length ? `<div class="table-wrap" tabindex="0" role="region" aria-label="Acquisti per fornitore">
      <table><thead><tr><th scope="col">Fornitore</th><th scope="col">Articoli di base</th><th scope="col">Attrezzi per Produzione</th><th scope="col">Valore acquistato</th></tr></thead>
      <tbody>${suppliers.map(supplier => {
        const articles = totals.get(supplier.id) ?? 0n;
        const equipment = equipmentTotals.get(supplier.id) ?? 0n;
        return `<tr>${cell("Fornitore",escape(supplier.name))}
          ${cell("Articoli di base",stockMoney(articles * BigInt(scale)),"numeric")}
          ${cell("Attrezzi per Produzione",stockMoney(equipment * BigInt(scale)),"numeric")}
          ${cell("Valore acquistato",stockMoney((articles + equipment) * BigInt(scale)),"numeric")}</tr>`;
      }).join("")}
      </tbody></table></div>` : "<p>Nessun fornitore presente.</p>"}</div>
    <div class="dialog-actions supplier-total-footer"><strong class="numeric">Totale acquisti · ${stockMoney(total * BigInt(scale))}</strong>${button("STAMPA","print-dialog","recipe-button")}${button("Chiudi","close")}</div>`;
  dialog.showModal();
}

function openStockValue() {
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Valore magazzino</h2>
    <button type="button" class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
    <div class="dialog-content"><p>Valore totale degli articoli di base in giacenza</p><strong class="stock-value-total">${totalStockMoney()}</strong></div>
    <div class="dialog-actions">${button("Chiudi","close")}</div>`;
  dialog.showModal();
}

let shopifySyncRunning = false;
async function syncShopify() {
  if (shopifySyncRunning) return;
  shopifySyncRunning = true;
  render();
  try {
    const result = await request("shopify-sync", {});
    await refresh();
    dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Shopify sincronizzato</h2>${button("Chiudi","close")}</div>
      <div class="dialog-content"><p>Clienti letti: <strong>${result.customers}</strong> · Nuovi: <strong>${result.new_customers}</strong></p>
      <p>Ordini letti: <strong>${result.orders}</strong> · Nuovi: <strong>${result.new_orders}</strong></p>
      <p>I dati già presenti sono aggiornati senza duplicati. I movimenti di Bilancio si registrano con il pulsante PASSA.</p></div>
      <div class="dialog-actions">${button("Chiudi","close","primary")}</div>`;
    if (!dialog.open) dialog.showModal();
  } catch (error) { notify(error.message); }
  finally { shopifySyncRunning = false; render(); }
}

function listing(key) {
  const [description,label,action,placeholder] = settings[key];
  const canCreate = !["equivalents","documents","ecommerce-sales","ecommerce-customers"].includes(key) && (!["units","vat_codes"].includes(key) || state.user.role === "admin");
  return `<div class="page-heading${key === "movements" ? " production-heading" : key === "private-sales" ? " private-sales-heading" : ""}"><div><h1>${sections[key][0]}</h1><p>${description}</p></div>
    ${key === "private-sales" ? '<div class="equipment-total" id="private-sales-total" aria-live="polite"><span>Totale vendite visualizzate</span><strong></strong></div>' : ""}
    ${key === "movements" ? `<div class="actions production-actions">
      ${button("Carica Profumo","produce","perfume-load","plus")}
      ${button("Carico a lista","produce-list","recipe-button","plus")}
      ${button("Scarica Profumo","unload","perfume-unload","minus")}
      ${button("SCARICO A LISTA","unload-list","recipe-button","minus")}</div>` : ""}
    <div class="actions">${key === "perfumes" ? button("Visual. Tabella Equivalenze","view-equivalences","recipe-button")
      + button("Scarica profumo","unload","perfume-unload")
      + button("Carica profumo","produce","perfume-load") : ""}
    ${key === "articles" ? button("VALORE MAGAZZINO","stock-value","perfume-load") : ""}
    ${button("STAMPA","print-page","recipe-button")}
    ${["ecommerce-sales","ecommerce-customers"].includes(key) && state.user.role === "admin" && !state.demo ? `<button type="button" class="button perfume-load" data-action="shopify-sync" ${shopifySyncRunning ? 'disabled aria-busy="true"' : ''}>${shopifySyncRunning ? "Sincronizzazione…" : "Sincronizza Shopify"}</button>` : ""}
    ${canCreate && key !== "users" && key !== "movements" ? button(label,action,"primary","plus") : ""}
    ${key === "articles" ? button("Nuovo Acquisto","purchase","recipe-button","plus") : ""}
    ${key === "purchases" ? button("Acquisto a lista","purchase-list","recipe-button","plus") : ""}</div></div>
    ${key === "balance" ? `<div class="equipment-total"><span>Saldo Bilancio</span><strong>${euro(state.balance_total)}</strong></div>` : ""}
    ${["ecommerce-sales","ecommerce-customers"].includes(key) && state.shopify_sync ? `<p>${state.shopify_sync.last_sync ? `Ultima sincronizzazione: ${escape(new Date(state.shopify_sync.last_sync).toLocaleString("it-IT"))}` : state.shopify_sync.configured ? "Collegamento Shopify configurato. Premi Sincronizza Shopify per aggiornare clienti e ordini." : "Collegamento Shopify da configurare sul server."}</p>` : ""}
    ${key === "cash" ? `<div class="equipment-total"><span>Saldo Cassa Cash</span><strong>${euro(state.cash_balance)}</strong></div>` : ""}
    ${key === "users" ? usersTabs(key) : ""}
    ${accountingSection(key) ? `<nav class="accounting-nav" aria-label="Gestione Contabilità">${["purchases","receipts"].map(tab =>
      `<a href="#${tab}" ${tab === key ? 'aria-current="page"' : ""}>${tab === "receipts" ? "LISTA APPORTO SOCI" : "LISTA ACQUISTO ARTICOLI/PRODOTTI"}</a>`).join("")}</nav>` : ""}
    ${["units","vat_codes","equivalents","documents","equipment"].includes(key) ? `<nav class="accounting-nav" aria-label="Elenchi">
      <a href="#units" ${key === "units" ? 'aria-current="page"' : ""}>Unità di misura</a>
      <a href="#vat_codes" ${key === "vat_codes" ? 'aria-current="page"' : ""}>Codici IVA</a>
      <a href="#equivalents" ${key === "equivalents" ? 'aria-current="page"' : ""}>Tabella Equivalenze</a>
      <a href="#documents" ${key === "documents" ? 'aria-current="page"' : ""}>Documenti acquisto</a>
      <a href="#equipment" ${key === "equipment" ? 'aria-current="page"' : ""}>Attrezzi per Produzione</a>
    </nav>` : ""}
    <section class="panel"><div class="panel-heading">${key === "users" ? '<div class="users-toolbar">' : ""}<label class="search">${icon("search")}<input type="search" id="search" aria-label="${placeholder}" placeholder="${placeholder}" value="${escape(query)}"></label>${key === "users" ? button(label,action,"primary","plus") + "</div>" : ""}${["purchases","documents"].includes(key) ? `<div class="actions"><label>Data acquisto<input id="purchase-date" type="date" value="${escape(purchaseDate)}"></label>
      <button type="button" class="button recipe-button" data-action="clear-purchase-date">Azzera data</button></div>` : ""}${key === "ecommerce-sales" ? `<div class="ecommerce-summary" id="ecommerce-summary" aria-live="polite">${ecommerceSummary(filtered(key))}</div>` : ""}<span class="count" id="count" aria-live="polite"></span></div>
    <div id="results">${table(key,filtered(key))}</div></section>
    ${key === "private-sales" ? '<div class="equipment-total" id="private-sales-total-bottom" aria-live="polite" style="margin-block:16px"><span>Totale vendite visualizzate</span><strong></strong></div>' : ""}
    ${key === "purchases" ? '<div class="purchase-search-total" id="purchase-search-total" role="status" hidden></div>' : ""}
    
    ${key === "perfumes" ? '<div class="perfume-stock-totals" id="perfume-stock-totals" aria-live="polite"><div><span>Totale valore a costo imponibile</span><strong data-total-cost></strong></div><div><span>Totale valore a vendita IVA inclusa</span><strong data-total-sale></strong></div><small>Valore delle giacenze dei profumi visualizzati</small></div>' : ""}
    ${key === "equipment" ? '<div class="equipment-total" id="equipment-total" role="status"><span>Totale attrezzi per produzione</span><strong></strong><span>IVA esclusa</span></div>' : ""}`;
}

function filtered(key) {
  const entries = accountingSection(key) ? state.accounting.filter(item =>
    item.kind === (key === "receipts" ? "customer" : "supplier")) : state[key];
  const filterDate = ["purchases","documents"].includes(key) ? purchaseDate : "";
  const term = query.trim().toLocaleLowerCase("it");
  const matches = entries.filter(item => (!filterDate || item.occurred_on === filterDate) && [item.document_number,item.name,item.code,item.actor,item.city,item.country,item.phone,
    item.number,item.customer_name,item.customer_email,item.email,
    item.contact,item.subject,item.description,item.notes,item.perfume_name,item.document_name,item.shopify_order,
    key === "articles" ? state.suppliers.find(supplier => supplier.id === item.supplier_id)?.name : undefined].some(value =>
    String(value ?? "").toLocaleLowerCase("it").includes(term)));
  if (key === "articles" && articlePerfumeOrder) {
    const names = new Map(state.perfumes.map(perfume => [perfume.id,perfume.name]));
    return matches.sort((a,b) => {
      const left = names.get(a.scentora_perfume_id) ?? "";
      const right = names.get(b.scentora_perfume_id) ?? "";
      if (!left || !right) return !left === !right ? a.name.localeCompare(b.name,"it",{sensitivity:"base"}) : !left ? 1 : -1;
      return (articlePerfumeOrder === "ascending" ? 1 : -1) * left.localeCompare(right,"it",{sensitivity:"base",numeric:true}) || a.name.localeCompare(b.name,"it",{sensitivity:"base"});
    });
  }
  if (key === "documents" && sortDocumentsByNumber) {
    return matches.sort((a,b) => a.document_number.localeCompare(b.document_number,"it",{numeric:true,sensitivity:"base"}));
  }
  return key === "purchases" ? matches.sort((a,b) =>
    (purchaseDateOrder === "ascending" ? 1 : -1) * a.occurred_on.localeCompare(b.occurred_on)) : matches;
}

const cell = (label,value,style = "") => `<td data-label="${label}" class="${style}">${value}</td>`;
function table(key, items, movementActions = key === "movements") {
  if (!items.length) {
    const messages = {articles:"Aggiungi il primo articolo di base.", perfumes:"Crea un profumo con la sua distinta base.",
      movements:"I movimenti confermati compariranno qui.", units:"Aggiungi un’unità di misura.", users:"Crea il primo utente.",
      "private-sales":"Registra la prima vendita privata.", cash:"Nessun movimento di cassa.",
      "sponsored-notes":"Inserisci la prima nota sponsorizzata.",
      balance:"Inserisci il primo movimento di entrata o uscita.",
      market:"Inserisci la prima scheda di mercato.",
      clients:"Aggiungi il primo cliente.", customers:"Aggiungi il primo cliente.", suppliers:"Aggiungi il primo fornitore.",
      "ecommerce-sales":"Gli ordini compariranno qui dopo l’importazione da Shopify.",
      "ecommerce-customers":"I clienti compariranno qui insieme agli ordini importati da Shopify.",
      equipment:"Aggiungi il primo attrezzo.", receipts:"Registra il primo apporto soci.", purchases:"Registra il primo acquisto."};
    return `<div class="empty"><span class="metric-icon">${icon(sections[key][1])}</span><strong>${query ? "Nessun risultato" : "Nessuna voce da mostrare"}</strong>
      <span>${query ? "Prova un altro termine di ricerca." : messages[key]}</span></div>`;
  }
  const headings = {
    articles:["Codice","Descrizione Articolo","Profumo NOSED","Unità","Costo unitario Imponibile","Giacenza","Valore Imponibile","Azioni","Fornitore"],
    perfumes:["Profumo NOSED","Unità","Costo distinta Imponibile","Prezzo vendita IVATO","Guadagno x Prodotto","Giacenza","Valore a Costo","Azioni"],
    movements:["Profumo","Data","Movimento","Descrizione","Operatore","Quantità","Valore a Costo Profumo","Note",...(movementActions ? ["Azioni"] : [])],
    "private-sales":["Data","Cliente","Profumo","Quantità","Prezzo unitario","Importo totale","Note","Azioni"],
    cash:["Data","Movimento","Descrizione","Cliente","Entrata","Uscita","Saldo progressivo","Note","Azioni"],
    balance:["Data","Movimento","N.ORD-SHOPI","Cliente/Descrizione","Entrata","Uscita","Saldo progressivo","Azioni"],
    market:["Data","Fornitore","Fragranza x ml","Fragranza x 100 ml","Scatola","Etichette","Bottiglia","Riempimento","Bollino","Note","Documenti PDF","Azioni"],
    "sponsored-notes":["Data","Argomento","Descrizione","Note","Azioni"],
    clients:["Nome","Indirizzo","Città","Telefono","Contabile","Azioni"],
    customers:["Nome","Indirizzo","Città","Telefono","Contabile","Azioni"],
    suppliers:["Nome","Indirizzo","Città","Nazione","Telefono","Contabile","Azioni"],
    receipts:["Data","Cliente","Descrizione","Importo","Note"],
    "ecommerce-sales":["Ordine","Data","Cliente","Pagamento","Stato","Totale ordine","Azioni"],
    "ecommerce-customers":["Cliente","Email","Telefono","Ordini","Totale speso"],
    equipment:["Data","Descrizione","Costo Imponibile","Fornitore","Note","Azioni"],
    documents:["NUM. DOC","Data acquisto","Fornitore","Totale documento"],
    purchases:["Data","NUM. DOC","Fornitore","Articolo di base","Costo unitario Imponibile","Unità di misura","Quantità","Totale Imponibile","Note","Azioni"],
    vat_codes:["Codice IVA","Azioni"],
    units:["Unità di misura"],
    equivalents:["Codice","Equivalenza","Profumo NOSED"],
    users:["Utente","Ruolo","Stato","Azioni"],
  }[key];
  const documentTotals = new Map();
  if (key === "documents") {
    for (const item of state.accounting) {
      if (item.kind === "supplier" && item.document_id != null) {
        documentTotals.set(item.document_id,(documentTotals.get(item.document_id) ?? 0n) + BigInt(item.amount));
      }
    }
  }
  const body = items.map(item => {
    const name = escape(item.name);
    switch (key) {
      case "articles": {
        const supplier = state.suppliers.find(entry => entry.id === item.supplier_id);
        return cell("Codice",`<span class="code">${escape(item.code)}</span>`)
          + cell("Descrizione Articolo",`<strong>${name}</strong>`)
          + cell("Profumo NOSED",escape(state.perfumes.find(perfume => perfume.id === item.scentora_perfume_id)?.name))
          + cell("Unità",escape(unit(item.unit))) + cell("Costo unitario Imponibile",unitEuro(item.cost),"numeric")
          + cell("Giacenza",`<button type="button" class="button inline text-link" data-action="article-history:${item.id}" title="Storico giacenza"><span class="stock ${item.stock ? "" : "zero"}">${format(item.stock)}</span></button>`,"numeric")
          + cell("Valore Imponibile",stockMoney(stockValue(item)),"numeric")
          + cell("Azioni",`<div class="article-actions">${button("Movimenta",`stock:${item.id}`,"inline")}
            <div class="article-edit-actions"><button type="button" class="button inline" data-action="article:${item.id}" title="Modifica" aria-label="Modifica articolo">Mod.</button>
              <button type="button" class="button article-delete" data-action="article:${item.id}" title="Elimina" aria-label="Elimina articolo">Elim.</button></div></div>`)
          + cell("Fornitore",supplier ? button(escape(supplier.name),`supplier-totals:${supplier.id}`,"inline text-link") : "");
      }
      case "perfumes":
        return cell("Profumo NOSED",`<div class="perfume-name-cell">
          <button type="button" class="photo-thumbnail" data-action="perfume-photo:${item.id}" aria-label="Foto di ${name}">${perfumePhoto(item)}</button>
          <strong>${name}</strong>${button("Scheda",`view-perfume-card:${item.id}`,"perfume-card-short")}</div>`) + cell("Unità",`<span class="perfume-unit-offset">${escape(unit(item.unit))}</span>`)
          + cell("Costo distinta Imponibile",euro(cost(item.id)),"numeric") + cell("Prezzo vendita IVATO",saleMoney.format(item.price / scale),"numeric")
          + cell("Guadagno x Prodotto",`<span title="Prezzo imponibile meno costo distinta base">${saleMoney.format(productProfit(item))}</span>`,"numeric")
          + cell("Giacenza",format(item.stock),"numeric")
          + cell("Valore a Costo",stockMoney(perfumeStockCost(item),purchaseDivisor * BigInt(scale)),"numeric")
          + cell("Azioni",button("Carica",`produce:${item.id}`,"inline perfume-load") + button("Distinta Art.",`perfume:${item.id}`,"inline recipe-button") + " " + button("Producibilità",`production-capacity:${item.id}`,"inline secondary"),"row-actions");
      case "movements":
        return cell("Profumo",`<strong>${name}</strong>`) + cell("Data",
          escape(shortDate(item.occurred_on ?? today.format(new Date(item.created.replace(" ","T")+"Z")))))
          + cell("Movimento",item.kind === "unload" ? (item.return_components ? "Scarico + rientro distinta" : "Scarico") : "Carico")
          + cell("Descrizione",escape(item.description))
          + cell("Operatore",escape(item.actor)) + cell("Quantità",format(item.amount),"numeric")
          + cell("Valore a Costo Profumo",euro(item.cost_value),"numeric")
          + cell("Note",escape(item.notes),"notes-cell")
          + (movementActions ? cell("Azioni",`<div class="purchase-actions">${button("Modifica",`edit-movement:${item.id}`,"recipe-button")}${button("Elimina",`confirm-movement:${item.id}`,"article-delete")}</div>`,"row-actions") : "");
      case "equivalents":
        return cell("Codice",escape(item.code)) + cell("Equivalenza",escape(item.description)) + cell("Profumo NOSED",name);
      case "vat_codes":
        return cell("Codice IVA",`<strong>${escape(item.name)}</strong>`) + cell("Azioni",state.user.role === "admin" ? button("Modifica",`vat-code:${item.id}`,"inline") + button("Elimina",`delete-vat-code:${item.id}`,"inline") : "—");
      case "units":
        return cell("Unità di misura",`<strong>${name}</strong>`);
      case "private-sales":
      case "cash": {
        const action = item.kind === "sale" ? "private-sale" : "cash-withdrawal";
        const actions = button("Modifica",action+":"+item.id,"inline recipe-button") + button("Elimina","confirm-private-cash:"+item.id,"inline article-delete");
        if (key === "private-sales") return cell("Data",shortDate(item.occurred_on)) + cell("Cliente",button(escape(item.name),`client-purchases:${item.client_id}`,"inline text-link")) + cell("Profumo",escape(item.perfume_name || "—")) + cell("Quantità",number.format(item.quantity),"numeric") + cell("Prezzo unitario",euro(item.unit_amount),"numeric") + cell("Importo totale",euro(item.amount),"numeric") + cell("Note",escape(item.notes),"notes-cell") + cell("Azioni",actions,"row-actions");
        return cell("Data",shortDate(item.occurred_on)) + cell("Movimento",item.kind === "sale" ? "Vendita privata" : item.direction === "in" ? "Entrata" : "Uscita") + cell("Descrizione",escape(item.description || (item.kind === "sale" ? "Vendita privata" : ""))) + cell("Cliente",item.kind === "sale" ? escape(item.name) : "—") + cell("Entrata",item.direction === "in" ? euro(item.amount) : "—","numeric") + cell("Uscita",item.direction === "out" ? euro(item.amount) : "—","numeric") + cell("Saldo progressivo",euro(item.balance),"numeric") + cell("Note",escape(item.notes),"notes-cell") + cell("Azioni",actions,"row-actions");
      }
      case "balance":
        return cell("Data",shortDate(item.occurred_on)) + cell("Movimento",`<span class="balance-direction balance-direction-${item.direction === "in" ? "in" : "out"}">${item.direction === "in" ? "ENTRATA" : "USCITA"}</span>`)
          + cell("N.ORD-SHOPI",escape(item.shopify_order))
          + cell("Cliente/Descrizione",escape(item.description),"notes-cell")
          + cell("Entrata",item.direction === "in" ? euro(item.amount) : "—","numeric")
          + cell("Uscita",item.direction === "out" ? euro(item.amount) : "—","numeric")
          + cell("Saldo progressivo",euro(item.balance),"numeric")
          + cell("Azioni",button("Modifica",item.private_sale_id ? `private-sale:${item.private_sale_id}` : `balance-movement:${item.id}`,"inline recipe-button") + button("Elimina",item.private_sale_id ? `confirm-private-cash:${item.private_sale_id}` : `confirm-balance:${item.id}`,"inline article-delete"),"row-actions");
      case "market":
        return cell("Data",shortDate(item.occurred_on)) + cell("Fornitore",`<strong>${name}</strong>`)
          + marketCostFields.map(([key,label]) => cell(label,unitEuro(item[key]),"numeric")).join("")
          + cell("Note",escape(item.notes),"notes-cell")
          + cell("Documenti PDF",(item.documents ?? []).map((doc,index) => `<a class="button inline recipe-button" href="/api/market/${item.id}/documents/${doc.id}" target="_blank" rel="noopener" title="${escape(doc.name)}">PDF ${index + 1}</a>`).join(" ") || "—")
          + cell("Azioni",button("Modifica",`market-record:${item.id}`,"inline recipe-button") + button("Elimina",`confirm-market:${item.id}`,"inline article-delete"),"row-actions");
      case "sponsored-notes":
        return cell("Data",shortDate(item.occurred_on)) + cell("Argomento",`<strong>${escape(item.subject)}</strong>`) + cell("Descrizione",escape(item.description),"notes-cell") + cell("Note",escape(item.notes),"notes-cell") + cell("Azioni",button("MODIFICA","sponsored-note:"+item.id,"inline recipe-button") + button("ELIMINA","confirm-sponsored-note:"+item.id,"inline article-delete"),"row-actions");
      case "clients":
      case "customers":
      case "suppliers":
        return cell("Nome",`<strong>${name}</strong>`) + cell("Indirizzo",escape(item.address))
          + cell("Città",escape(item.city)) + (key === "suppliers" ? cell("Nazione",escape(item.country)) : "")
          + cell("Telefono",escape(item.phone))
          + cell("Contabile",button("Contabile",`ledger:${item.id}`,"inline"))
          + cell("Azioni",button("Modifica",`${item.kind}:${item.id}`,"inline"),"row-actions");
      case "ecommerce-sales":
        return ecommerceOrderCells(item);
      case "ecommerce-customers": {
        const orders = state["ecommerce-sales"].filter(order => order.customer_id === item.id);
        return cell("Cliente",button(escape(item.name || item.email || "Cliente Shopify"),`ecommerce-customer:${item.id}`,"inline text-link"))
          + cell("Email",escape(item.email)) + cell("Telefono",escape(item.phone))
          + cell("Ordini",number.format(orders.length),"numeric") + cell("Totale speso",escape(ecommerceSpent(orders)));
      }
      case "equipment":
        return cell("Data",shortDate(item.occurred_on)) + cell("Descrizione",escape(item.description))
          + cell("Costo Imponibile",saleMoney.format(item.amount / scale),"numeric") + cell("Fornitore",escape(item.contact))
          + cell("Note",escape(item.notes),"notes-cell")
          + cell("Azioni",button("Modifica",`equipment:${item.id}`,"recipe-button")
            + " " + button("Elimina",`delete-equipment:${item.id}`,"article-delete"),"row-actions");
      case "documents":
        return cell("NUM. DOC",button(escape(item.document_number),`purchase-document:${item.id}`,"inline text-link")) + cell("Data acquisto",shortDate(item.occurred_on)) + cell("Fornitore",escape(item.contact))
          + cell("Totale documento",stockMoney((documentTotals.get(item.id) ?? 0n) * BigInt(scale)),"numeric");
      case "receipts":
      case "purchases":
        return cell("Data",shortDate(item.occurred_on))
          + (key === "purchases" ? cell("NUM. DOC",item.document_id ? button(escape(item.document_number),`purchase-document:${item.document_id}`,"inline text-link") : escape(item.document_number)) : "")
          + cell(key === "receipts" ? "Cliente" : "Fornitore",item.contact_id ? button(escape(item.contact),`ledger:${item.contact_id}`,"inline text-link") : `<strong>${escape(item.contact)}</strong>`)
          + cell(key === "receipts" ? "Descrizione" : "Articolo di base",escape(item.description))
          + (key === "purchases" ? cell("Costo unitario Imponibile",unitEuro(item.unit_cost),"numeric")
            + cell("Unità di misura",escape(item.unit)) + cell("Quantità",format(item.quantity),"numeric") : "")
          + cell(key === "receipts" ? "Importo" : "Totale Imponibile",euro(item.amount),"numeric")
          + cell("Note",escape(item.notes),"notes-cell")
          + (key === "purchases" ? cell("Azioni",`<div class="purchase-actions">
            <button type="button" class="button recipe-button" data-action="edit-purchase:${item.id}" title="Modifica acquisto" aria-label="Modifica acquisto">M</button>
            <button type="button" class="button article-delete" data-action="delete-purchase:${item.id}" title="Elimina acquisto" aria-label="Elimina acquisto">E</button>
          </div>`) : "");
      default:
        return cell("Utente",`<strong>${name}</strong>`) + cell("Ruolo",item.role === "admin" ? "Amministratore" : "Operatore")
          + cell("Stato",`<span class="stock ${item.active ? "" : "zero"}">${item.active ? "Attivo" : "Disattivato"}</span>`)
          + cell("Azioni",button("Modifica",`user:${item.id}`,"inline"),"row-actions");
    }
  }).map(row => `<tr>${row}</tr>`).join("");
  return `<div class="table-wrap" tabindex="0" role="region" aria-label="Tabella ${sections[key][0]}"><table aria-label="${sections[key][0]}"><thead><tr>${headings.map(label => `<th scope="col"${key === "articles" && label === "Profumo NOSED" ? ` aria-sort="${articlePerfumeOrder ?? "none"}"` : key === "purchases" && label === "Data" ? ` aria-sort="${purchaseDateOrder}"` : key === "documents" && label === "NUM. DOC" && sortDocumentsByNumber ? ' aria-sort="ascending"' : ""}>${key === "documents" && label === "NUM. DOC"
    ? button("NUM. DOC ↑","sort-document-number","recipe-button")
    : key === "purchases" && label === "Data"
    ? button(purchaseDateOrder === "ascending" ? "Data ↑" : "Data ↓","sort-purchase-date","recipe-button")
    : key === "articles" && label === "Profumo NOSED"
    ? button(`Profumo NOSED ${articlePerfumeOrder === "descending" ? "Z–A ↓" : "A–Z ↑"}`,"sort-article-perfume","recipe-button")
    : key === "articles" && label === "Fornitore"
    ? '<button type="button" class="button inline text-link" data-action="supplier-totals" title="Totali acquisti per fornitore">Fornitore</button>'
    : key === "perfumes" && label === "Profumo" ? '<span style="font-size:1rem;white-space:nowrap">Profumo NOSED</span>'
    : key === "perfumes" && label === "Unità" ? '<span class="perfume-unit-offset">Unità</span>'
    : key === "documents" && label === "Totale documento" ? 'Totale documento<br><span>Imponibile</span>' : key === "purchases" && label.endsWith(" Imponibile") ? label.replace(" Imponibile", "<br>Imponibile") : label}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>`;
}

const options = (items,id,label = item => item.name) => '<option value="">Seleziona…</option>' +
  items.map(item => `<option value="${item.id}" ${item.id === id ? "selected" : ""}>${escape(label(item))}</option>`).join("");
const moneyInputValue = value => {
  if (value == null || String(value).trim() === "") return "";
  const normalized = String(value).trim().replace(",", ".");
  if (!/^\d+(?:\.\d{0,6})?$/.test(normalized)) return value;
  const [whole,fraction = ""] = normalized.split(".");
  return whole + "," + fraction.padEnd(2,"0");
};
const input = (label,name,value = "",attrs = "required") => {
  const monetary = label.includes("(€)") && name !== "price";
  return `<label>${label}<input name="${name}" value="${escape(monetary ? moneyInputValue(value) : value)}" ${monetary ? 'data-money-input' : ""} ${attrs}></label>`;
};
const numericInput = (label,name,value,required = true) => input(label,name,value == null ? "" : value / scale,`inputmode="decimal" maxlength="22" ${required ? "required" : ""}`);
const vatFields = item => {
  const rate = item?.vat_rate ?? 0;
  const codes = [...(state.vat_codes ?? [])];
  if (!codes.some(code => code.rate === rate) && item) codes.push({rate,name:`${rate / 100}% (salvata)`});
  const choices = '<option value="">Seleziona…</option>' + codes.map(code => `<option value="${code.rate / 100}" ${code.rate === rate ? "selected" : ""}>${escape(code.name)}</option>`).join("");
  return select("IVA (%)","vat_rate",choices) + input("Importo Ivato (€)","gross_amount","",'readonly aria-live="polite"');
};
const select = (label,name,choices,required = true) =>
  `<label>${label}<select name="${name}" ${required ? "required" : ""}>${choices}</select></label>`;
const units = id => select("Unità di misura","unit",options(state.units,id));
const selected = (a,b) => a === b ? "selected" : "";

function equipmentLine() {
  return `<tr>
    <td><input name="description" aria-label="Descrizione" maxlength="200" required></td>
    <td><input data-money-input name="amount" aria-label="Importo (€)" inputmode="decimal" maxlength="22" required></td>
    <td><input name="notes" aria-label="Note" maxlength="1000"></td>
    <td><button type="button" class="icon-button" data-action="remove-equipment-line" aria-label="Rimuovi riga">${icon("close")}</button></td>
  </tr>`;
}

function clearProductionSimulation() {
  const panel = dialog.querySelector("#production-simulation");
  if (panel) { panel.hidden = true; panel.innerHTML = ""; }
}

async function simulateProductionList(control) {
  const form = dialog.querySelector('form[data-form="produce-list"]');
  if (!form || !form.reportValidity()) return;
  const data = formData(form);
  const snapshot = JSON.stringify(data.lines);
  const panel = form.querySelector("#production-simulation");
  control.disabled = true;
  panel.hidden = false;
  panel.textContent = "Verifica delle disponibilità in corso…";
  try {
    const result = await request("simulate-production-list",data);
    if (!form.isConnected || snapshot !== JSON.stringify(formData(form).lines)) {
      if (form.isConnected) clearProductionSimulation();
      return;
    }
    panel.innerHTML = `<h3>${result.possible ? "Produzione possibile: tutti gli articoli sono disponibili." : "Produzione non possibile: verifica le mancanze indicate."}</h3>
      <p>Simulazione: nessun movimento registrato e nessuna giacenza modificata.</p>
      ${result.problems.length ? `<ul>${result.problems.map(problem => `<li>${escape(problem)}</li>`).join("")}</ul>` : ""}
      ${result.articles.length ? `<div class="table-wrap"><table aria-label="Simulazione produzione"><thead><tr>
        <th>Articolo</th><th>Unità</th><th>Necessario</th><th>Disponibile</th><th>Mancante</th></tr></thead>
        <tbody>${result.articles.map(item => `<tr><td>${escape(item.code ? item.code + " · " + item.name : item.name)}</td>
          <td>${escape(item.unit)}</td><td>${format(item.required)}</td><td>${format(item.stock)}</td>
          <td><strong>${item.missing ? format(item.missing) : "—"}</strong></td></tr>`).join("")}</tbody></table></div>` : ""}`;
  } catch (error) {
    if (form.isConnected) { panel.hidden = false; panel.textContent = error.message; }
  } finally { control.disabled = false; }
}

function privateSaleTotal(price, quantity) {
  const match = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(price.trim());
  if (!match || !/^\d+$/.test(quantity.trim())) return null;
  const count = BigInt(quantity.trim());
  const unit = BigInt(match[1]) * 100n + BigInt((match[2] || "").padEnd(2,"0"));
  const total = unit * count;
  if (count < 1n || count > 1000000000n || unit <= 0n || total > 100000000000n) return null;
  return total;
}

function saleCentsMoney(cents) {
  return stockMoney(cents * BigInt(scale) * BigInt(scale) / 100n);
}

function openClientPurchases(id) {
  const entries = state["private-sales"].filter(item => item.client_id === id);
  const client = state.clients.find(item => item.id === id);
  const total = entries.reduce((sum,item) => sum + BigInt(item.amount),0n);
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Acquisti · ${escape(client?.name || entries[0]?.name || "Cliente")}</h2>
    <button type="button" class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
    <div class="dialog-content"><div class="table-wrap"><table aria-label="Prodotti acquistati dal cliente"><thead><tr>
      <th>Data</th><th>Profumo</th><th>Quantità</th><th>Prezzo unitario</th><th>Totale</th><th>Note</th></tr></thead><tbody>
      ${entries.map(item => `<tr><td>${shortDate(item.occurred_on)}</td><td>${escape(item.perfume_name || "—")}</td>
        <td>${number.format(item.quantity)}</td><td>${euro(item.unit_amount)}</td><td>${euro(item.amount)}</td><td>${escape(item.notes)}</td></tr>`).join("")}
      </tbody></table></div><p class="sale-total-preview">Totale acquistato: <strong>${stockMoney(total * BigInt(scale))}</strong></p></div>
    <div class="dialog-actions">${button("STAMPA","print-dialog","recipe-button")}${button("Chiudi","close")}</div>`;
  if (!dialog.open) dialog.showModal();
}

function privateSaleLine() {
  return `<tr><td><select name="perfume_id" aria-label="Profumo" required>${options(state.perfumes)}</select></td>
    <td><input name="quantity" aria-label="Quantità" type="number" min="1" max="1000000000" step="1" value="1" required></td>
    <td><input name="amount" aria-label="Prezzo unitario (€)" inputmode="decimal" maxlength="22" required></td>
    <td class="numeric" data-sale-line-total>—</td>
    <td><button type="button" class="icon-button" data-action="remove-private-sale-line" aria-label="Rimuovi riga">${icon("close")}</button></td></tr>`;
}

function productionLine(unload = false) {
  return `<tr><td><select name="perfume" aria-label="Profumo" required>${options(state.perfumes,null, item => unload ? `${item.name} · ${format(item.stock)} ${unit(item.unit)} disponibili` : item.name)}</select></td>
    <td><input name="amount" aria-label="${unload ? "Quantità da scaricare" : "Quantità da caricare"}" inputmode="decimal" maxlength="22" required></td>
    <td><button type="button" class="icon-button" data-action="remove-production-line" aria-label="Rimuovi riga">${icon("close")}</button></td></tr>`;
}

function purchaseLine() {
  return `<tr><td data-purchase-code></td>
    <td><select name="article" aria-label="Descrizione Articolo" required>${options(state.articles,null,articleLabel)}</select></td>
    <td data-purchase-perfume></td><td data-purchase-unit></td><td data-purchase-cost class="numeric"></td>
    <td><input name="quantity" aria-label="Quantità" inputmode="decimal" maxlength="22" required></td>
    <td><input name="note" aria-label="Note" maxlength="1000"></td>
    <td><button type="button" class="icon-button" data-action="remove-purchase-line" aria-label="Rimuovi riga">${icon("close")}</button></td></tr>`;
}

function recipeLine(line = {}) {
  return `<div class="recipe-line">
    ${select("Articolo di base","lineArticle",options(state.articles,line.article,articleLabel))}
    ${numericInput("Quantità per unità","lineAmount",line.amount)}
    <button type="button" class="icon-button" data-action="remove-line" aria-label="Rimuovi riga">${icon("close")}</button>
    <span class="line-meta"></span>
    <strong class="line-meta form-error" role="status" hidden></strong></div>`;
}

function perfumeFormSnapshot(form) {
  const fields = new FormData(form);
  fields.delete("recipeSource");
  return JSON.stringify([...fields]);
}

function perfumeNavigation(id) {
  const index = state.perfumes.findIndex(item => item.id === id);
  return [-1,1].map(direction => {
    const label = direction < 0 ? "Profumo precedente" : "Profumo successivo";
    const target = state.perfumes[index + direction];
    return `<button type="button" class="icon-button perfume-step" aria-label="${label}" title="${label}"
      data-action="step-perfume:${target?.id ?? ""}" ${target ? "" : "disabled"}>${direction < 0 ? "‹" : "›"}</button>`;
  }).join("");
}

const marketCostFields = [["fragrance_ml","Importo fragranza x ml"],["fragrance_100","Importo fragranza x 100 ml"],["box_cost","Importo scatola"],["label_cost","Importo etichette"],["bottle_cost","Importo bottiglia"],["filling_cost","Importo riempimento"],["seal_cost","Importo bollino"]];

function modal(action,id,keepEquivalences = false) {
  const item = id ? ({
    "vat-code":state.vat_codes, "delete-vat-code":state.vat_codes,
    equipment:state.equipment, "delete-equipment":state.equipment,
    "private-sale":state["private-sales"], "cash-withdrawal":state.cash,
    "sponsored-note":state["sponsored-notes"],
    "market-record":state.market,
    "balance-movement":state.balance,
    article:state.articles, stock:state.articles, perfume:state.perfumes,
    "perfume-card":state.perfumes, produce:state.perfumes, user:state.users, client:state.clients, customer:state.customers, supplier:state.suppliers,
  }[action] || []).find(record => record.id === id) : undefined;
  let title, fields, label = "Salva";
  switch (action) {
    case "vat-code":
      title = item ? "Modifica codice IVA" : "Nuovo codice IVA";
      fields = input("Aliquota IVA (%)","vat_rate",item ? item.rate / 100 : "",'inputmode="decimal" required');
      break;
    case "delete-vat-code":
      if (!item) return;
      title = "Eliminare il codice IVA?";
      fields = `<p>Confermi l’eliminazione del codice <strong>${escape(item.name)}</strong> dall’elenco?</p><p>Le aliquote già salvate nelle schede restano invariate.</p>`;
      label = "Elimina";
      break;
    case "article":
      title = item ? "Modifica articolo" : "Nuovo articolo di base";
      fields = `<div class="form-grid">${input("Codice","codice",item?.code,'maxlength="40"')}
        ${input("Descrizione Articolo","descrizione",item?.name,'required maxlength="120"')}
        ${select("Profumo NOSED","scentora_perfume_id",options(state.perfumes,item?.scentora_perfume_id),false)}
        ${select("Fornitore","supplier_id",options(state.suppliers,item?.supplier_id),false)}
        ${units(item?.unit)}
        ${numericInput("Costo unitario Imponibile (€)","cost",item?.cost)}${vatFields(item)}
        ${item ? "" : numericInput("Giacenza iniziale","stock",null,false)}</div>
        <label class="notes-field">Note<textarea name="notes" rows="3" maxlength="1000">${escape(item?.notes)}</textarea></label>`;
      break;
    case "stock":
      title = "Movimenta articolo";
      fields = `<p><strong>${escape(item.name)}</strong> · ${format(item.stock)} ${escape(unit(item.unit))} disponibili</p>
        <div class="form-grid">${select("Movimento","direction",'<option value="in">Carico</option><option value="out">Scarico</option>')}
        ${numericInput("Quantità","amount")}</div>`;
      break;
    case "perfume-card": {
      if (!item) return;
      title = "Scheda Profumo · " + item.name;
      const card = perfumeCardData(id);
      fields = `<p>Compila la scheda descrittiva. La foto è quella già associata al profumo.</p>
        ${button("Carica esempio After Hours",`card-example:${id}`,"secondary")}
        <div class="form-grid">${cardFields.map(([key,label]) => input(label,key,card[key] || "",'maxlength="2000"')).join("")}</div>
        <label>Descrizione<textarea name="description" rows="4" maxlength="2000">${escape(card.description)}</textarea></label>`;
      break;
    }
    case "perfume":
      if (!state.articles.length) return notify("Crea prima un articolo di base.");
      title = item ? "Modifica profumo" : "Nuovo profumo";
      fields = `<div class="form-grid">${input("Nome profumo","profumo",item?.name,'required maxlength="120"')}
        ${units(item?.unit ?? state.units.find(x => x.name === "pz.")?.id)}
        <div class="perfume-pricing">${input("Prezzo vendita (€)","price",item ? saleNumber.format(item.price / scale) : "",'inputmode="decimal" maxlength="22" required')}
          <div class="recipe-cost"><span id="net-price-label">Prezzo vendita imponibile</span>
            <output id="net-price" aria-labelledby="net-price-label" title="IVA 22% scorporata"></output></div>
          <div class="recipe-cost"><span id="recipe-cost-label">Costo distinta</span>
          <output id="recipe-cost" aria-labelledby="recipe-cost-label"></output></div>
          <div class="recipe-cost"><span id="sale-margin-label">Margine</span>
            <output id="sale-margin" aria-labelledby="sale-margin-label"></output></div></div></div>
        ${item ? photoControls(item) + `<div class="card-tools">${button("Scheda Profumo",`view-perfume-card:${id}`,"recipe-button")}${button("Inserisci / Modifica Scheda",`edit-perfume-card:${id}`,"secondary")}</div>` : ""}
        <fieldset><legend>Distinta base</legend><div id="recipe-lines">${(item ? recipe(id) : [{}]).map(recipeLine).join("")}</div>
        ${button("Aggiungi articolo","add-line","secondary","plus")}</fieldset>`;
      break;
    case "unload-list":
    case "produce-list":
      if (!state.perfumes.length) return notify("Crea prima un profumo con la sua distinta base.");
      title = action === "unload-list" ? "Scarico profumi a lista" : "Carico profumi a lista";
      label = action === "unload-list" ? "Conferma scarico a lista" : "Conferma carico a lista";
      fields = `<div class="form-grid">${input("Data","data",today.format(new Date()),'type="date" required')}
        ${input("Descrizione","description","",'maxlength="200"')}</div>
        <div class="table-scroll"><table class="production-lines"><thead><tr><th>Profumo</th><th>${action === "unload-list" ? "Quantità da scaricare" : "Quantità da caricare"}</th><th>Azioni</th></tr></thead>
        <tbody>${productionLine(action === "unload-list")}</tbody></table></div>
        ${button("Aggiungi profumo","add-production-line","secondary","plus")}
        <label class="notes-field">Note<textarea name="note" rows="3" maxlength="1000"></textarea></label>
        ${action === "produce-list" ? '<div id="production-simulation" aria-live="polite" hidden></div>' : ""}`;
      break;
    case "produce":
      if (!state.perfumes.length) return notify("Crea prima un profumo con la sua distinta base.");
      title = "Carica profumo";
      label = "Conferma carico";
      fields = `<div class="form-grid">${input("Data","data",today.format(new Date()),'type="date" required')}
        ${select("Profumo","perfume",options(state.perfumes,id || (state.perfumes.length === 1 ? state.perfumes[0].id : null)))}
        ${numericInput("Quantità da caricare","amount")}
        ${input("Descrizione","description","",'maxlength="200"')}</div><div id="production-preview" aria-live="polite"></div>`;
      break;
    case "unload":
      if (!state.perfumes.length) return notify("Crea prima un profumo.");
      title = "Scarica profumo";
      label = "Conferma scarico";
      fields = `<div class="form-grid">${input("Data","data",today.format(new Date()),'type="date" required')}
        ${select("Profumo","perfume",options(state.perfumes,state.perfumes.length === 1 ? state.perfumes[0].id : null,
          item => `${item.name} · ${format(item.stock)} ${unit(item.unit)} disponibili`))}
        ${numericInput("Quantità da scaricare","amount")}
        ${input("Descrizione","description","",'maxlength="200"')}</div>
        <label class="notes-field">Note<textarea name="note" rows="3" maxlength="1000"></textarea></label>`;
      break;
    case "unit":
      title = "Nuova unità di misura";
      fields = input("Unità di misura","unità","","required maxlength=24");
      break;
    case "private-sale-list":
      title = "Nuova vendita privata a lista";
      label = "SALVA E PASSA IN BILANCIO";
      fields = `<div class="form-grid">${input("Data","data",today.format(new Date()),'type="date" required')}
        ${select("Cliente","client_id",options(state.clients)+'<option value="__create_client__">+ CREA CLIENTE</option>')}</div>
        <div class="table-wrap"><table class="private-sale-lines"><thead><tr><th>Profumo</th><th>Quantità</th><th>Prezzo unitario (€)</th><th>Totale (€)</th><th>Azioni</th></tr></thead>
        <tbody>${privateSaleLine()}</tbody></table></div>
        ${button("Aggiungi profumo","add-private-sale-line","secondary","plus")}
        <p id="private-sale-list-total" class="purchase-total" aria-live="polite"></p>
        <label class="notes-field">Note<textarea name="notes" rows="3" maxlength="1000"></textarea></label>`;
      break;
    case "private-sale":
    case "cash-withdrawal": {
      const sale = action === "private-sale";
      if (sale) label = "SALVA E PASSA IN BILANCIO";
      title = sale ? (item ? "Modifica vendita privata" : "Nuova vendita privata") : (item ? "Modifica movimento Cassa Cash" : "Nuovo movimento Cassa Cash");
      const clients = [...state.clients];
      if (item?.client_id && !clients.some(c=>c.id===item.client_id)) clients.push({id:item.client_id,name:item.name});
      fields = `${sale ? "" : select("Movimento","direction",`<option value="in" ${item?.direction === "in" ? "selected" : ""}>ENTRATA</option><option value="out" ${!item || item.direction === "out" ? "selected" : ""}>USCITA</option>`)}<div class="form-grid">${input("Data","data",item?.occurred_on || today.format(new Date()),'type="date" required')}
        ${sale ? select("Cliente","client_id",options(clients,item?.client_id)+'<option value="__create_client__">+ CREA CLIENTE</option>') : input("Descrizione","description",item?.description || "",'maxlength="200"')}
        ${sale ? select("Profumo","perfume_id",options(state.perfumes,item?.perfume_id),false) : ""}
        ${sale ? input("Quantità","quantity",item?.quantity ?? 1,'type="number" min="1" max="1000000000" step="1" required') : ""}
        ${input(sale ? "Prezzo unitario (€)" : "Importo (€)","amount",item ? (sale ? item.unit_amount : item.amount) / scale : "",'inputmode="decimal" required maxlength="22"')}</div>
        ${sale ? '<p id="private-sale-total" class="sale-total-preview" aria-live="polite"></p>' : ""}
        <label class="notes-field">Note<textarea name="notes" rows="3" maxlength="1000">${escape(item?.notes)}</textarea></label>`;
      break;
    }
    case "balance-movement":
      title = item ? "Modifica movimento Bilancio" : "Nuovo movimento Bilancio";
      fields = `<div class="form-grid">${select("Movimento","direction",`<option value="in" ${!item || item.direction === "in" ? "selected" : ""}>ENTRATA</option><option value="out" ${item?.direction === "out" ? "selected" : ""}>USCITA</option>`)}
        ${input("Data","data",item?.occurred_on || today.format(new Date()),'type="date" required')}
        ${input("N.ORD-SHOPI","shopify_order",item?.shopify_order,'maxlength="80"')}
        ${input("Cliente/Descrizione","description",item?.description,'required maxlength="500"')}
        ${input("Importo (€)","amount",item ? String(item.amount / scale).replace(".",",") : "",'inputmode="decimal" required maxlength="22"')}</div>`;
      break;
    case "market-record": {
      title = item ? "Modifica scheda mercato" : "Nuova scheda mercato";
      const suppliers = [...state.suppliers];
      if (item && !suppliers.some(s => s.id === item.supplier_id)) suppliers.push({id:item.supplier_id,name:item.name});
      fields = `<div class="form-grid">${input("Data","data",item?.occurred_on || today.format(new Date()),'type="date" required')}
        ${select("Fornitore","supplier_id",options(suppliers,item?.supplier_id))}
        ${marketCostFields.map(([key,label]) => input(label + " (€)",key,item ? String(item[key] / scale).replace(".",",") : "",
          'inputmode="decimal" maxlength="22"')).join("")}</div>
        <label class="notes-field">Note<textarea name="notes" rows="4" maxlength="5000">${escape(item?.notes)}</textarea></label>
        <div class="market-document"><label>Aggiungi documenti PDF<input type="file" name="market_pdf" accept=".pdf,application/pdf" multiple></label>
          <small>Fino a 7 documenti per scheda, massimo 10 MB ciascuno. I nuovi PDF si aggiungono a quelli già presenti.</small>
          ${(item?.documents ?? []).map((doc,index) => `<div class="market-document-entry"><p><a class="button inline recipe-button"
            href="/api/market/${item.id}/documents/${doc.id}" target="_blank" rel="noopener">Apri PDF ${index + 1}</a> ${escape(doc.name)}</p>
            <label class="market-remove-document"><input type="checkbox" name="remove_documents" value="${doc.id}">Rimuovi questo PDF al salvataggio</label></div>`).join("")}</div>${item ? `<span data-market-existing="${(item.documents ?? []).length}" hidden></span>` : ""}`;
      break;
    }
    case "sponsored-note":
      title = item ? "Modifica nota sponsorizzata" : "Inserimento nuova nota";
      fields = `<div class="form-grid">${input("Data","data",item?.occurred_on || today.format(new Date()),'type="date" required')}
        ${input("Argomento","subject",item?.subject,'required maxlength="200"')}</div>
        <label class="notes-field">Descrizione<textarea name="description" rows="4" maxlength="5000">${escape(item?.description)}</textarea></label>
        <label class="notes-field">Note<textarea name="notes" rows="4" maxlength="5000">${escape(item?.notes)}</textarea></label>`;
      break;
    case "client":
    case "customer":
    case "supplier":
      title = action !== "supplier" ? (item ? "Modifica cliente" : "Nuovo cliente")
        : (item ? "Modifica fornitore" : "Nuovo fornitore");
      fields = `<div class="form-grid">${input("Nome","nome",item?.name,'required maxlength="120"')}
        ${input("Indirizzo","indirizzo",item?.address,'maxlength="200"')}
        ${input("Città","città",item?.city,'maxlength="100"')}
        ${action === "supplier" ? input("Nazione","nazione",item?.country,'maxlength="100"') : ""}
        ${input("Telefono","telefono",item?.phone,'type="tel" maxlength="48"')}</div>`;
      break;
    case "purchase-list":
      if (!state.suppliers.length) return notify("Crea prima un fornitore.");
      if (!state.articles.length) return notify("Crea prima un articolo di base.");
      title = "Acquisto a lista";
      label = "Salva";
      fields = `<div class="form-grid">${input("Data","data",today.format(new Date()),'type="date" required')}
        ${select("Fornitore","contact",options(state.suppliers))}
        ${input("NUM. DOC","document_number","","maxlength=\"80\"")}</div>
        <div class="table-wrap" tabindex="0" role="region" aria-label="Righe di acquisto">
          <table class="purchase-lines"><thead><tr>
            ${["Codice","Descrizione Articolo","Profumo NOSED","Unità di misura","Costo unitario (€)","Quantità","Note","Azioni"].map(heading => `<th scope="col">${heading}</th>`).join("")}
          </tr></thead><tbody>${purchaseLine()}</tbody></table>
        </div>
        ${button("Aggiungi articolo","add-purchase-line","secondary","plus")}`;
      break;
    case "delete-purchase": {
      const row = state.accounting.find(item => item.id === id && item.kind === "supplier");
      if (!row) return;
      title = "Eliminare l’acquisto?";
      label = "Conferma eliminazione";
      fields = `<div class="delete-summary"><strong>${escape(row.description)}</strong>
        <small>${escape(row.contact)} · ${format(row.quantity)} ${escape(row.unit)} · ${euro(row.amount)}</small></div>
        <p>Verrà eliminata la riga selezionata e stornato il carico di magazzino, se applicato.</p>`;
      break;
    }
    case "receipt":
    case "edit-purchase":
    case "purchase": {
      const receipt = action === "receipt";
      const original = action === "edit-purchase" ? state.accounting.find(row => row.id === id && row.kind === "supplier") : null;
      if (action === "edit-purchase" && !original) return;
      const contacts = receipt ? state.customers : [...state.suppliers];
      if (original && !contacts.some(entry => entry.id === original.contact_id)) {
        contacts.push({id: original.contact_id,name: original.contact});
      }
      const products = receipt ? state.perfumes : [...state.articles];
      if (original && !products.some(entry => entry.id === original.article_id)) {
        products.push({id: original.article_id,name: original.description});
      }
      if (receipt && !contacts.length) return notify("Crea prima un cliente.");
      if (!receipt && !products.length) return notify("Crea prima un articolo di base.");
      title = receipt ? "Apporto Soci" : original ? "Modifica acquisto" : "Nuovo acquisto articolo";
      label = receipt ? "Registra" : original ? "Salva" : "Registra acquisto";
      fields = `<div class="form-grid">${input("Data","data",original?.occurred_on ?? today.format(new Date()),'type="date" required')}
        ${select(receipt ? "SOCIO" : "Fornitore","contact",options(contacts,original?.contact_id) + (receipt ? "" : '<option value="__create_supplier__">+ CREA FORNITORE</option>'))}
        ${receipt ? "" : input("NUM. DOC","document_number",original?.document_number,'maxlength="80"')}
        ${receipt ? input("Descrizione","description","",'required maxlength="500"') + numericInput("Importo (€)","amount")
          : select("Articolo di base","article",options(products,original?.article_id,articleLabel))
            + input("Costo unitario (€)","purchase_cost",original ? String(original.unit_cost / scale).replace(".",",") : "",'inputmode="decimal" maxlength="22" required')
            + input("Unità di misura","display_unit","","readonly")
            + numericInput("Quantità","quantity",original?.quantity)}</div>
        ${receipt ? "" : '<p class="purchase-total" id="purchase-total" aria-live="polite"></p>'}
        <label class="notes-field">Note<textarea name="note" rows="3" maxlength="1000">${escape(original?.notes)}</textarea></label>`;
      break;
    }
    case "equipment-list":
      if (!state.suppliers.length) return notify("Crea prima un fornitore.");
      title = "Attrezzi a lista";
      fields = `<div class="form-grid">
        ${input("Data","data",today.format(new Date()),'type="date" required')}
        ${select("Fornitore","supplier_id",options(state.suppliers))}
        </div><div class="table-wrap" tabindex="0" role="region" aria-label="Attrezzi da registrare">
          <table class="equipment-lines"><thead><tr><th scope="col">Descrizione</th><th scope="col">Importo (€)</th>
            <th scope="col">Note</th><th scope="col">Azioni</th></tr></thead><tbody>${equipmentLine()}</tbody></table>
        </div>${button("Aggiungi attrezzo","add-equipment-line","secondary","plus")}`;
      break;
    case "equipment": {
      if (id && !item) return;
      const suppliers = [...state.suppliers];
      if (item && !suppliers.some(supplier => supplier.id === item.supplier_id)) {
        suppliers.push({id:item.supplier_id,name:item.contact});
      }
      if (!suppliers.length) return notify("Crea prima un fornitore.");
      title = item ? "Modifica attrezzo" : "Nuovo attrezzo";
      fields = `<div class="form-grid">
        ${input("Data","data",item?.occurred_on ?? today.format(new Date()),'type="date" required')}
        ${input("Descrizione","description",item?.description,'maxlength="200" required')}
        <div class="wide-field">${select("Fornitore","supplier_id",options(suppliers,item?.supplier_id))}</div>
        ${numericInput("Importo Imponibile (€)","amount",item?.amount)}${vatFields(item)}
        </div><label class="notes-field">Note<textarea name="notes" rows="3" maxlength="1000">${escape(item?.notes)}</textarea></label>`;
      break;
    }
    case "delete-equipment":
      if (!item) return;
      title = "Eliminare l’attrezzo?";
      label = "Conferma eliminazione";
      fields = `<div class="delete-summary"><strong>${escape(item.description)}</strong></div>`;
      break;
    case "user":
      title = item ? "Modifica utente" : "Nuovo utente";
      fields = `<div class="form-grid">${input("Utente","utente",item?.name,'required maxlength="120"')}
        ${select("Ruolo","role",`<option value="operator" ${selected(item?.role,"operator")}>Operatore</option><option value="admin" ${selected(item?.role,"admin")}>Amministratore</option>`)}
        ${input(item ? "Nuova password (facoltativa)" : "Password","password","",`type="password" autocomplete="new-password" minlength="5" maxlength="256" ${item ? "" : "required"}`)}
        ${select("Stato","active",`<option value="true">Attivo</option><option value="false" ${item?.active === 0 ? "selected" : ""}>Disattivato</option>`)}</div>`;
      break;
  }
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">${title}</h2><div class="dialog-heading-actions">${action === "perfume" && item ? perfumeNavigation(id) : ""}
    ${action === "private-sale" && !item ? button("A LISTA","open-private-sale-list","recipe-button","plus") : ""}
    ${action === "equipment" && !item ? button("Carica a lista","open-equipment-list","recipe-button","plus") : ""}
      <button type="button" class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div></div>
    <form data-form="${action}" data-id="${id || ""}">
      <div class="dialog-content">${fields}<p class="form-error" role="alert" hidden></p></div>
      <div class="dialog-actions">${item && ["article","client","customer","supplier"].includes(action)
        ? button("Elimina",`confirm-${action}-delete:${item.id}`,"article-delete delete-start") : ""}
        ${action === "perfume" ? `<div class="perfume-footer-tools">${recipeCopyControls(id)}
          <button type="button" class="button secondary" data-action="toggle-equivalences"
            aria-controls="recipe-equivalences" aria-expanded="${keepEquivalences}">Vis. Tabella Equivalenze</button></div>` : ""}
        ${(item && ["article","perfume","client","customer","supplier","user","equipment"].includes(action)) || action === "edit-purchase"
          ? button("STAMPA","print-dialog","recipe-button") : ""}
        ${["unload","unload-list"].includes(action) ? '<button class="button recipe-button delete-start" type="submit" data-return-components="true">SCARICA E CARICA DISTINTA BASE</button>' : ""}
        ${action === "produce-list" ? button("Simula Produzione","simulate-production-list","recipe-button delete-start") : ""}
        ${button("Annulla","close")}<button class="button primary" type="submit">${label}</button></div>
    </form>`;
  if (action === "perfume") {
    dialog.innerHTML = `<div class="perfume-editor">${dialog.innerHTML}</div>
      <aside id="recipe-equivalences" aria-labelledby="recipe-equivalences-title" ${keepEquivalences ? "" : "hidden"}>
        <div class="dialog-heading"><h2 id="recipe-equivalences-title">Tabella Equivalenze</h2>
          <button type="button" class="icon-button" data-action="toggle-equivalences"
            aria-label="Chiudi Tabella Equivalenze">${icon("close")}</button></div>
        ${table("equivalents",state.equivalents ?? [])}
      </aside>`;
  }
  if (action === "receipt" || action === "purchase" || action === "edit-purchase" || action === "purchase-list" || action === "equipment-list" || action === "produce-list" || action === "unload-list" || action === "unload" || action === "private-sale" || action === "private-sale-list" || action === "cash-withdrawal" || action === "balance-movement") {
    dialog.querySelector("form").dataset.requestKey = crypto.randomUUID();
  }
  if (action === "perfume") {
    const form = dialog.querySelector("form");
    form.dataset.initialFields = perfumeFormSnapshot(form);
  }
  if (!dialog.open) dialog.showModal();
  updatePreview();
}

function recipeCopyControls(id) {
  const sources = state.perfumes.filter(item => item.id !== id && state.recipes.some(line => line.perfume === item.id));
  return `<div class="recipe-copy">
    <button type="button" class="button recipe-button" data-action="show-recipe-copy"
      aria-controls="recipe-copy-picker" aria-expanded="false">Carica distinta Art. da:</button>
    <div id="recipe-copy-picker" hidden>
      ${sources.length ? `${select("Profumo","recipeSource",options(sources,null),false)}
        <small>La scelta sostituisce le righe della distinta nella scheda.</small>`
        : "<small>Nessun altro profumo ha una distinta da copiare.</small>"}
    </div></div>`;
}

function confirmArticleDelete(id) {
  const item = article(id);
  if (!item) return;
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Eliminare l’articolo?</h2>
    <button class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
    <form data-form="delete-article" data-id="${id}">
      <div class="dialog-content">
        <div class="delete-summary"><strong>${escape(item.name)}</strong>
          ${item.code ? `<small>Codice ${escape(item.code)}</small>` : ""}
          <small>Giacenza ${format(item.stock)} ${escape(unit(item.unit))}</small></div>
        <p>L’articolo verrà rimosso dall’archivio operativo. Gli acquisti già registrati resteranno nello storico.</p>
        <p class="form-error" role="alert" hidden></p>
      </div>
      <div class="dialog-actions">
        ${button("Annulla",`article:${id}`)}
        <button class="button article-delete delete-confirm" type="submit">Conferma eliminazione</button>
      </div>
    </form>`;
  dialog.querySelector(`[data-action="article:${id}"]`).focus();
}

function confirmContactDelete(kind,id) {
  const item = state[kind === "client" ? "clients" : kind === "customer" ? "customers" : "suppliers"].find(contact => contact.id === id);
  if (!item) return;
  const label = kind !== "supplier" ? "cliente" : "fornitore";
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Eliminare il ${label}?</h2>
    <button class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
    <form data-form="delete-contact" data-id="${id}">
      <div class="dialog-content">
        <div class="delete-summary"><strong>${escape(item.name)}</strong></div>
        <p>La scheda verrà rimossa dall’anagrafica operativa. I movimenti già registrati resteranno in Contabilità.</p>
        <p class="form-error" role="alert" hidden></p>
      </div>
      <div class="dialog-actions">
        ${button("Annulla",`${kind}:${id}`)}
        <button class="button article-delete delete-confirm" type="submit">Conferma eliminazione</button>
      </div>
    </form>`;
  dialog.querySelector(`[data-action="${kind}:${id}"]`).focus();
}

function editMovement(id) {
  const item = state.movements.find(movement => movement.id === id);
  if (!item) return;
  const day = item.occurred_on ?? today.format(new Date(item.created.replace(" ","T") + "Z"));
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Modifica ${item.kind === "unload" ? "scarico" : "carico"}</h2>
    <button type="button" class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
    <form data-form="edit-movement" data-id="${id}">
      <div class="dialog-content">
        <div class="form-grid">${input("Data","data",day,'type="date" required')}
          ${input("Profumo","display_perfume",item.name,"readonly")}
          ${numericInput("Quantità","amount",item.amount)}
          ${input("Descrizione","description",item.description,'maxlength="200"')}</div>
        <label class="notes-field">Note<textarea name="note" rows="3" maxlength="1000">${escape(item.notes)}</textarea></label>
        <p class="form-error" role="alert" hidden></p>
      </div>
      <div class="dialog-actions">${button("Annulla","close")}<button class="button primary" type="submit">Salva</button></div>
    </form>`;
  dialog.showModal();
}

function confirmMovement(id) {
  const item = state.movements.find(movement => movement.id === id);
  if (!item) return;
  const load = item.kind !== "unload";
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Eliminare il movimento?</h2>
    <button class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
    <form data-form="cancel-movement" data-id="${id}">
      <div class="dialog-content">
        <div class="delete-summary"><strong>${escape(item.name)}</strong>
          <small>${load ? "Carico" : "Scarico"} · Quantità ${format(item.amount)}</small></div>
        <p>${load ? "Il profumo prodotto sarà sottratto dalla giacenza e gli articoli consumati saranno reintegrati."
          : item.return_components ? "La quantità scaricata sarà reintegrata nel profumo e i componenti rientrati saranno sottratti dal magazzino." : "La quantità scaricata sarà reintegrata nella giacenza del profumo."}</p>
        <p class="form-error" role="alert" hidden></p>
      </div>
      <div class="dialog-actions">
        <button class="button secondary" type="button" data-action="close" autofocus>Annulla</button>
        <button class="button article-delete delete-confirm" type="submit">Conferma eliminazione</button>
      </div>
    </form>`;
  dialog.showModal();
}

const equivalenceKey = value => (value ?? "").trim().normalize("NFC").toLocaleLowerCase("it");

function recipeEquivalenceWarning(item, perfumeName) {
  if (!item || !perfumeName.trim()) return "";
  const code = equivalenceKey(item.code);
  const equivalences = state.equivalents ?? [];
  const matches = equivalences.filter(entry => code
    ? equivalenceKey(entry.code) === code
    : equivalenceKey(entry.description) === equivalenceKey(item.name));
  if (!matches.length || matches.some(entry => equivalenceKey(entry.name) === equivalenceKey(perfumeName))) return "";
  const names = [...new Set(matches.map(entry => entry.name))].join(", ");
  return `Non corrispondenza tra profumo ed equivalenza. L’articolo selezionato corrisponde a ${names}.`;
}

function updatePreview() {
  const marketForm = dialog.querySelector('form[data-form="market-record"]');
  if (marketForm) {
    const ml = marketForm.elements.fragrance_ml.value.trim();
    const previousMl = marketForm.dataset.fragranceMl;
    if ((previousMl !== undefined && previousMl !== ml) || (previousMl === undefined && !marketForm.elements.fragrance_100.value)) {
      const value = Number(ml.replace(",","."));
      marketForm.elements.fragrance_100.value = ml && Number.isFinite(value) && value >= 0
        ? (Math.round(value * 100 * 1000000) / 1000000).toLocaleString("it-IT",{useGrouping:false,maximumFractionDigits:6,minimumFractionDigits:2}) : "";
    }
    marketForm.dataset.fragranceMl = ml;
  }
  const singleSale = dialog.querySelector('form[data-form="private-sale"]');
  if (singleSale) {
    const total = privateSaleTotal(singleSale.elements.amount.value,singleSale.elements.quantity.value);
    singleSale.querySelector("#private-sale-total").textContent = total === null ? "Totale da registrare: —" : "Totale da registrare: " + saleCentsMoney(total);
  }
  const saleTotal = dialog.querySelector("#private-sale-list-total");
  if (saleTotal) {
    let total = 0n, valid = true;
    dialog.querySelectorAll(".private-sale-lines tbody tr").forEach(row => {
      const value = privateSaleTotal(row.querySelector('[name="amount"]').value,row.querySelector('[name="quantity"]').value);
      row.querySelector("[data-sale-line-total]").textContent = value === null ? "—" : saleCentsMoney(value);
      if (value === null) valid = false; else total += value;
    });
    saleTotal.textContent = (valid ? "Totale da registrare: " : "Totale righe compilate: ") + saleCentsMoney(total) + (valid ? "" : " · completa le righe mancanti");
  }
  const vatForm = dialog.querySelector('form:is([data-form="article"],[data-form="equipment"])');
  if (vatForm) {
    const net = (vatForm.elements.cost ?? vatForm.elements.amount).value.trim().replace(",", ".");
    const vat = vatForm.elements.vat_rate.value.trim().replace(",", ".");
    const valid = net !== "" && vat !== "" && Number.isFinite(Number(net)) && Number.isFinite(Number(vat)) && Number(vat) >= 0 && Number(vat) <= 100;
    vatForm.elements.gross_amount.value = valid ? (Math.round((Number(net) * (1 + Number(vat) / 100) + Number.EPSILON) * 100) / 100).toLocaleString("it-IT", {minimumFractionDigits:2,maximumFractionDigits:2}) : "";
  }
  const purchase = dialog.querySelector('form:is([data-form="purchase"],[data-form="edit-purchase"])');
  if (purchase) {
    const id = Number(purchase.elements.article.value);
    const original = state.accounting.find(row => row.id === Number(purchase.dataset.id));
    const item = article(id);
    const sameArticle = original && original.article_id === id;
    let cost = sameArticle ? original.unit_cost : item?.cost;
    const costField = purchase.elements.purchase_cost;
    if (costField) {
      if (purchase.dataset.costArticle !== String(id)) {
        costField.value = cost == null ? "" : String(cost / scale).replace(".",",");
        purchase.dataset.costArticle = String(id);
      }
      const value = Number(costField.value.trim().replace(",", ".")) * scale;
      cost = /^\d+(?:[.,]\d{1,6})?$/.test(costField.value.trim()) && value <= 1e9 * scale
        ? Math.round(value) : undefined;
    } else {
      purchase.elements.display_cost.value = cost == null ? "" : unitEuro(cost);
    }
    purchase.elements.display_unit.value = sameArticle ? original.unit : item ? unit(item.unit) : "";
    const preview = purchase.querySelector("#purchase-total");
    const quantity = purchase.elements.quantity.value.trim().replace(",", ".");
    const match = /^(\d*)(?:\.(\d{0,6}))?$/.exec(quantity);
    preview.textContent = "";
    if (cost === 0 && !costField) preview.textContent = "Imposta il costo unitario nella scheda dell’articolo di base.";
    else if (cost !== undefined && cost !== null && match && quantity && quantity !== ".") {
      const scaled = BigInt((match[1] || "0") + (match[2] || "").padEnd(6,"0"));
      const cents = (BigInt(cost) * scaled + purchaseDivisor / 2n) / purchaseDivisor;
      if (scaled <= BigInt(1e9 * scale) && cents <= BigInt(1e9 * 100)) {
        preview.textContent = `Totale acquisto ${euro(Number(cents) * cent)}`;
      }
    }
  }
  let totalCost = 0;
  const perfumeName = dialog.querySelector('input[name="profumo"]')?.value ?? "";
  dialog.querySelectorAll(".recipe-line").forEach(line => {
    const item = article(Number(line.querySelector("select").value));
    line.querySelector(".line-meta").textContent = item ? `${unit(item.unit)} · ${unitEuro(item.cost)} per unità · ${format(item.stock)} disponibili` : "";
    const warning = line.querySelector(".form-error");
    const message = recipeEquivalenceWarning(item,perfumeName);
    warning.hidden = !message;
    if (warning.textContent !== message) warning.textContent = message;
    const quantity = Number(line.querySelector("input").value.replace(",","."));
    if (Number.isFinite(quantity) && quantity > 0) totalCost += lineCost(item,quantity);
  });
  const recipeCost = dialog.querySelector("#recipe-cost");
  if (recipeCost) {
    const formatted = euro(totalCost);
    if (recipeCost.value !== formatted) recipeCost.value = formatted;
    const price = parseSalePrice(dialog.querySelector('input[name="price"]').value);
    const net = price === null ? null : Math.round(Number(price) * 100 / (1 + saleVatRate)) / 100;
    const netOutput = dialog.querySelector("#net-price");
    const marginOutput = dialog.querySelector("#sale-margin");
    netOutput.value = net === null ? "—" : saleMoney.format(net);
    marginOutput.value = net > 0 ? marginPercent.format((net - totalCost / scale) / net) : "—";
  }
  const preview = dialog.querySelector("#production-preview");
  if (!preview) return;
  const form = dialog.querySelector("form");
  const perfume = state.perfumes.find(item => item.id === Number(form.elements.perfume.value));
  const quantity = Number(form.elements.amount.value.replace(",","."));
  if (!perfume) { preview.innerHTML = ""; return; }
  preview.innerHTML = `<div class="preview"><strong>Scarico previsto dal magazzino</strong><ul>${recipe(perfume.id).map(line => {
    const item = article(line.article);
    const required = line.amount * (Number.isFinite(quantity) && quantity > 0 ? quantity : 1);
    return `<li><span>${escape(item.name)}</span><span>${format(required)} ${escape(unit(item.unit))}${required > item.stock ? ' · Giacenza insufficiente' : ''}</span></li>`;
  }).join("")}</ul><small>${quantity > 0 ? `Carico in ${escape(unit(perfume.unit))}` : "Quantità mostrate per una singola unità."}</small></div>`;
}

function parseSalePrice(text) {
  const value = text.trim();
  if (/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{0,2})?$/.test(value)) {
    return value.replaceAll(".", "").replace(",", ".");
  }
  if (/^(?:\d+\.\d{0,2}|[.,]\d{1,2})$/.test(value)) return value.replace(",", ".");
  return null;
}

document.addEventListener("focusout", event => {
  const field = event.target;
  if (field.matches("[data-money-input]")) {
    field.value = moneyInputValue(field.value);
    if (dialog.contains(field)) updatePreview();
    return;
  }
  if (!field.matches('form[data-form="perfume"] input[name="price"]')) return;
  const value = parseSalePrice(field.value);
  if (value !== null) {
    field.value = saleNumber.format(Number(value));
    updatePreview();
  }
});

function formData(form) {
  const action = form.dataset.form;
  const data = Object.fromEntries(new FormData(form));
  if (form.dataset.id) data.id = Number(form.dataset.id);
  if (data.unit) data.unit = Number(data.unit);
  if (action === "balance-movement") data.request_key = form.dataset.requestKey;
  if (action === "market-record") {
    data.supplier_id = Number(data.supplier_id);
    data.remove_documents = [...form.querySelectorAll('input[name="remove_documents"]:checked')].map(field => Number(field.value));
    delete data.market_pdf;
  }
  if (action === "article") {
    data.scentora_perfume_id = data.scentora_perfume_id ? Number(data.scentora_perfume_id) : null;
    data.supplier_id = data.supplier_id ? Number(data.supplier_id) : null;
  }
  if (action === "produce" || action === "unload") data.id = Number(data.perfume);
  if (action === "private-sale-list") return {
    data: data.data, client_id: Number(data.client_id), notes: data.notes, request_key: form.dataset.requestKey,
    lines: [...form.querySelectorAll(".private-sale-lines tbody tr")].map(row => ({
      perfume_id: Number(row.querySelector('[name="perfume_id"]').value),
      amount: row.querySelector('[name="amount"]').value,
      quantity: row.querySelector('[name="quantity"]').value
    }))
  };
  if (action === "private-sale" || action === "cash-withdrawal") { data.perfume_id = data.perfume_id ? Number(data.perfume_id) : null; data.client_id = data.client_id ? Number(data.client_id) : null; data.request_key = form.dataset.requestKey; }
  if (action === "produce-list" || action === "unload-list") {
    return {data: data.data, description: data.description, note: data.note, request_key: form.dataset.requestKey,
      lines: [...form.querySelectorAll(".production-lines tbody tr")].map(row => ({
        perfume: Number(row.querySelector('[name="perfume"]').value),
        amount: row.querySelector('[name="amount"]').value
      }))};
  }
  if (action === "unload") data.request_key = form.dataset.requestKey;
  if (action === "equipment-list") {
    return {
      data: data.data, supplier_id: Number(data.supplier_id), request_key: form.dataset.requestKey,
      lines: [...form.querySelectorAll(".equipment-lines tbody tr")].map(row =>
        Object.fromEntries([...row.querySelectorAll("input")].map(field => [field.name,field.value]))),
    };
  }
  if (action === "equipment") data.supplier_id = Number(data.supplier_id);
  if (action === "user") data.active = data.active === "true";
  if (action === "client" || action === "customer" || action === "supplier") data.kind = action;
  if (action === "receipt" || action === "purchase" || action === "edit-purchase") {
    data.contact = Number(data.contact);
    data.request_key = form.dataset.requestKey;
  }

  if (action === "purchase" || action === "edit-purchase") {
    data.article = Number(data.article);
    const item = article(data.article);
    data.unit = item?.unit;
    data.unit_cost = item ? item.cost / scale : null;
    delete data.display_cost;
    delete data.display_unit;
  }
  if (action === "purchase-list") {
    return {
      data: data.data, contact: Number(data.contact), request_key: form.dataset.requestKey,
      document_number: data.document_number,
      lines: [...form.querySelectorAll(".purchase-lines tbody tr")].map(row => {
        const id = Number(row.querySelector('[name="article"]').value);
        const item = article(id);
        return {article: id, unit: item?.unit, unit_cost: item ? item.cost / scale : null,
          quantity: row.querySelector('[name="quantity"]').value,
          note: row.querySelector('[name="note"]').value};
      }),
    };
  }
  if (action === "perfume") {
    const price = parseSalePrice(data.price);
    if (price === null) throw new Error("Inserisci un prezzo di vendita con al massimo due decimali.");
    data.price = price;
    data.recipe = [...form.querySelectorAll(".recipe-line")].map(line => ({
      article: Number(line.querySelector("select").value), amount: line.querySelector("input").value,
    }));
  }
  return data;
}

async function openLedger(id) {
  const contact = [...state.customers, ...(state.clients ?? []), ...state.suppliers].find(item => item.id === id);
  const movement = state.accounting.find(item => item.contact_id === id);
  const equipment = state.equipment.filter(item => item.supplier_id === id);
  const name = contact?.name ?? movement?.contact ?? equipment[0]?.contact;
  const kind = contact?.kind ?? movement?.kind ?? (equipment.length ? "supplier" : null);
  if (!name) return;
  const category = kind !== "supplier" ? "Apporto Soci" : "Acquisto Articoli";
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Contabile · ${escape(name)}</h2>
    <div class="dialog-heading-actions">
      ${kind === "supplier" ? '<button type="button" id="ledger-notes" class="button recipe-button" aria-controls="ledger-content" disabled>ELENCO SEPARATO</button>' : ""}
      <button class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button>
    </div></div>
    <div class="dialog-content" id="ledger-content"><p role="status">Caricamento movimenti…</p></div>
    <div class="dialog-actions">${button("STAMPA","print-dialog","recipe-button")} ${button("Chiudi","close")}</div>`;
  const content = dialog.querySelector("#ledger-content");
  dialog.showModal();
  try {
    const {movements} = await request(`contacts/${id}/ledger`);
    if (!dialog.open || !content.isConnected) return;
    const detail = movements.length ? `<div class="table-wrap" tabindex="0" role="region" aria-label="${category}">
      <table><thead><tr><th scope="col">Data</th><th scope="col">Descrizione</th><th scope="col">Importo</th><th scope="col">Note</th></tr></thead>
      <tbody>${movements.map(item => `<tr>${cell("Data",escape(shortDate(item.occurred_on)),"date-cell")}
        ${cell("Descrizione",escape(item.description))}${cell("Importo",euro(item.amount),"numeric")}${cell("Note",escape(item.notes),"notes-cell")}</tr>`).join("")}</tbody>
      <tfoot><tr><th scope="row" colspan="2">Totale</th>
        ${cell("Totale",euro(movements.reduce((sum,item) => sum + item.amount,0)),"numeric")}<td></td>
      </tr></tfoot></table></div>`
      : `<p><strong>Nessun movimento registrato.</strong></p><p>Qui compariranno i movimenti della sezione ${category} in Gestione Contabilità.</p>`;
    const equipmentRows = kind === "supplier" ? equipment : [];
    const equipmentTotal = equipmentRows.reduce((sum,item) => sum + BigInt(item.amount),0n);
    const grandTotal = movements.reduce((sum,item) => sum + BigInt(item.amount),equipmentTotal);
    const out = amount => stockMoney(amount * BigInt(scale));
    const equipmentDetail = equipmentRows.length ? `<h3>Attrezzi per Produzione</h3>
      <div class="table-wrap" tabindex="0" role="region" aria-label="Attrezzi per Produzione">
        <table><thead><tr><th scope="col">Data</th><th scope="col">Descrizione</th><th scope="col">Importo Imponibile</th><th scope="col">Note</th></tr></thead>
        <tbody>${equipmentRows.map(item => `<tr>${cell("Data",shortDate(item.occurred_on))}
          ${cell("Descrizione",escape(item.description))}${cell("Costo Imponibile",saleMoney.format(item.amount / scale),"numeric")}${cell("Note",escape(item.notes),"notes-cell")}</tr>`).join("")}</tbody>
        </table></div><p class="ledger-equipment-total">Totale attrezzi Imponibile · <strong>${out(equipmentTotal)}</strong></p>` : "";
    const totalLine = equipmentRows.length ? `<p><strong>Totale acquisti Imponibile · ${out(grandTotal)}</strong></p>` : "";
    const fullDetail = (equipmentRows.length && !movements.length ? "" : detail) + equipmentDetail + totalLine;
    content.innerHTML = fullDetail;
    const toggle = dialog.querySelector("#ledger-notes");
    if (toggle && movements.length) {
      const totals = new Map();
      for (const {notes, amount} of movements) {
        const note = notes?.trim() ?? "";
        totals.set(note, (totals.get(note) ?? 0) + amount);
      }
      const summary = `<div class="table-wrap" tabindex="0" role="region" aria-label="Totali per nota">
        <table><thead><tr><th scope="col">Fornitore</th><th scope="col">Nota</th><th scope="col">Totale</th></tr></thead>
        <tbody>${[...totals].map(([note, amount]) => `<tr>${cell("Fornitore",escape(name))}
          ${cell("Nota",note ? "Totale per " + escape(note) : "Senza note","notes-cell")}
          ${cell("Totale",saleMoney.format(amount / scale),"numeric")}</tr>`).join("")}</tbody></table></div>`;
      let showSummary = false;
      toggle.disabled = false;
      toggle.addEventListener("click", () => {
        showSummary = !showSummary;
        content.innerHTML = showSummary ? summary + equipmentDetail + totalLine : fullDetail;
        toggle.textContent = showSummary ? "VEDI MOVIMENTI" : "ELENCO SEPARATO";
        dialog.scrollTop = 0;
      });
    }
  } catch (error) {
    if (!dialog.open || !content.isConnected) return;
    if (error.status === 401) {
      dialog.close();
      renderLogin();
      notify("Sessione scaduta. Accedi nuovamente.");
      return;
    }
    content.innerHTML = `<p class="form-error" role="alert">${escape(error.message)}</p>`;
  }
}

function confirmComponentReturn(form, action) {
  const movement = state.movements.find(item => item.id === Number(form.dataset.id));
  const data = formData(form);
  const title = action === "cancel-movement" ? "Elimina scarico e rientro distinta"
    : action === "edit-movement" ? "Modifica scarico e rientro distinta" : "Scarica e carica distinta base";
  const entries = action === "unload-list" ? data.lines
    : [{perfume: data.perfume || movement?.perfume, amount: data.amount ?? (movement ? format(movement.amount) : "")}];
  const summary = entries.map(entry => {
    const perfume = state.perfumes.find(item => item.id === Number(entry.perfume));
    return `<li><strong>${escape(perfume?.name || movement?.name || "Profumo")}</strong><span>${escape(String(entry.amount))} ${escape(perfume ? unit(perfume.unit) : "")}</span></li>`;
  }).join("");
  const message = action === "cancel-movement"
    ? "Il profumo sarà reintegrato in giacenza. I componenti caricati con questo scarico saranno sottratti dal magazzino."
    : action === "edit-movement"
      ? "La giacenza del profumo e le quantità dei componenti rientrati saranno adeguate alla modifica."
      : "I profumi indicati saranno scaricati. I componenti della relativa distinta base saranno ricaricati in magazzino.";
  return new Promise(resolve => {
    const confirmation = document.createElement("dialog");
    confirmation.className = "component-confirmation";
    confirmation.setAttribute("aria-labelledby","component-confirm-title");
    confirmation.setAttribute("aria-describedby","component-confirm-description");
    confirmation.innerHTML = `<div class="dialog-heading"><div class="component-confirm-heading">
        <span class="component-confirm-icon">${icon("box")}</span><div><small>CONFERMA MOVIMENTO</small><h2 id="component-confirm-title">${title}</h2></div></div>
        <button type="button" class="icon-button" data-confirm-cancel aria-label="Chiudi">${icon("close")}</button></div>
      <div class="dialog-content"><p id="component-confirm-description">${message}</p>
        <ul class="component-confirm-summary">${summary}</ul>
        <p class="component-confirm-hint">Procedere con l’aggiornamento delle giacenze?</p></div>
      <div class="dialog-actions"><button type="button" class="button secondary" data-confirm-cancel autofocus>Annulla</button>
        <button type="button" class="button primary" data-confirm-accept>Conferma operazione</button></div>`;
    let accepted = false;
    confirmation.querySelectorAll("[data-confirm-cancel]").forEach(button => button.addEventListener("click",()=>confirmation.close()));
    confirmation.querySelector("[data-confirm-accept]").addEventListener("click",()=>{ accepted = true; confirmation.close(); });
    confirmation.addEventListener("close",()=>{ confirmation.remove(); resolve(accepted); },{once:true});
    document.body.append(confirmation);
    confirmation.showModal();
  });
}

document.addEventListener("submit", async event => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  event.preventDefault();
  const action = form.dataset.form || "login";
  const submit = event.submitter || form.querySelector('[type="submit"]');
  if (form.dataset.saving === "true") return;
  const returnRequested = ["unload","unload-list"].includes(action) && submit.dataset.returnComponents === "true";
  const returnMovement = ["edit-movement","cancel-movement"].includes(action)
    && state.movements.find(item => item.id === Number(form.dataset.id))?.return_components;
  if (form.dataset.confirming === "true") return;
  if (returnRequested || returnMovement) {
    form.dataset.confirming = "true";
    let confirmed;
    try { confirmed = await confirmComponentReturn(form, action); }
    finally { form.dataset.confirming = "false"; }
    if (!confirmed || !form.isConnected) return;
  }
  form.dataset.saving = "true";
  const submitButtons = [...form.querySelectorAll('[type="submit"]')];
  const errorBox = form.querySelector('.form-error[role="alert"]');
  const label = submit.innerHTML;
  submitButtons.forEach(button => button.disabled = true);
  submit.textContent = action === "login" ? "Accesso in corso…" : "Salvataggio…";
  errorBox.hidden = true;
  try {
    const data = formData(form);
    if (action === "market-record") {
      const files = [...form.elements.market_pdf.files];
      const existing = Number(form.querySelector("[data-market-existing]")?.dataset.marketExisting || 0);
      if (existing - data.remove_documents.length + files.length > 7) throw new Error("Puoi allegare al massimo 7 PDF per scheda.");
      data.documents = [];
      for (const file of files) {
        if (!/\.pdf$/i.test(file.name) || file.size > 10 * 1024 * 1024) throw new Error("Ogni documento deve essere un PDF di massimo 10 MB.");
        const encoded = await new Promise((resolve,reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",")[1]);
          reader.onerror = () => reject(new Error("Impossibile leggere il PDF. Riprova."));
          reader.readAsDataURL(file);
        });
        data.documents.push({name:file.name,data:encoded});
      }
    }
    if (["unload","unload-list"].includes(action)) data.return_components = submit.dataset.returnComponents === "true";
    await request(data.kind ? "contact" : action, data);
    if (dialog.open) dialog.close();
    await refresh();
    if (action === "client" && privateSaleDraft) restorePrivateSale(true);
    if (action === "supplier" && supplierPurchaseDraft) restoreSupplierPurchase(true);
    if(action === "perfume-card") viewPerfumeCard(data.id);
    const messages = {
      produce: "Carico registrato e magazzino aggiornato.",
      unload: "Scarico registrato e giacenza aggiornata.",
      purchase: "Acquisto registrato e giacenza aggiornata.",
      "edit-purchase": "Acquisto modificato.",
      "delete-purchase": "Acquisto eliminato.",
      "purchase-list": "Acquisti registrati e giacenze aggiornate.",
      "private-sale": "Vendita salvata: Cassa Cash e Gestione Bilancio aggiornate.",
      "private-sale-list": "Vendite salvate: Cassa Cash e Gestione Bilancio aggiornate.",
      "pass-ecommerce-balance": "Entrata registrata in Gestione Bilancio.",
      "balance-movement": "Movimento salvato e saldo aggiornato.",
      "delete-balance-movement": "Movimento eliminato e saldo aggiornato.",
      "market-record": "Scheda mercato salvata.",
      "delete-market-record": "Scheda mercato eliminata.",
      "equipment-list": "Attrezzi registrati.",
      "delete-article": "Articolo eliminato.",
      "delete-contact": "Scheda eliminata.",
      "edit-movement": "Movimento modificato e giacenze aggiornate.",
      "cancel-movement": "Movimento eliminato e giacenze aggiornate.",
    };
    if (action !== "login") notify(messages[action] || "Modifiche salvate.");
  } catch (error) {
    if (error.status === 401 && action !== "login") {
      if (dialog.open) dialog.close();
      renderLogin();
      notify("Sessione scaduta. Accedi nuovamente.");
      return;
    }
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    form.dataset.saving = "false";
    submitButtons.forEach(button => button.disabled = false);
    submit.innerHTML = label;
  }
});

document.addEventListener("click", async event => {
  const control = event.target.closest("[data-action]");
  if (!control) return;
  const [action,id] = control.dataset.action.split(":");
  if (action === "print-page" || action === "print-dialog") printReport(action === "print-dialog");
  else if (action === "view-equivalences") {
    dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Tabella Equivalenze</h2>
      <button type="button" class="icon-button" data-action="close" aria-label="Chiudi">${icon("close")}</button></div>
      <div class="dialog-content">${table("equivalents",state.equivalents ?? [])}</div>
      <div class="dialog-actions">${button("STAMPA","print-dialog","recipe-button")}${button("Chiudi","close")}</div>`;
    dialog.showModal();
  }
  else if (action === "client-purchases") openClientPurchases(Number(id));
  else if (action === "supplier-totals") openSupplierTotals(Number(id));
  else if (action === "view-perfume-card") viewPerfumeCard(Number(id));
  else if (action === "edit-perfume-card") modal("perfume-card",Number(id));
  else if (action === "card-example") fillCardExample();
  else if (action === "zoom-perfume-photo") zoomPerfumePhoto(Number(id));
  else if (action === "perfume-photo") openPerfumePhoto(Number(id));
  else if (action === "remove-perfume-photo") {
    const container = control.closest("[data-photo-editor]");
    if (window.confirm("Rimuovere la foto di questo profumo?")) await updatePerfumePhoto(container,null);
  }
  else if (action === "production-capacity") openProductionCapacity(Number(id));
  else if (action === "article-history") await openArticleHistory(Number(id));
  else if (action === "ecommerce-order") openEcommerceOrder(Number(id));
  else if (action === "edit-ecommerce-order") openEcommerceOrder(Number(id),true);
  else if (action === "save-ecommerce-order") {
    const controls = dialog.querySelector(".ecommerce-order-status");
    if (!controls || control.disabled) return;
    control.disabled = true;
    try {
      await request("ecommerce-order-status",{id:Number(id), revision:Number(control.dataset.revision),
        payment_status:controls.querySelector('[name="order_payment"]').value,
        fulfillment_status:controls.querySelector('[name="order_fulfillment"]').value});
      await refresh();
      if (dialog.open && controls.isConnected) openEcommerceOrder(Number(id));
      notify("Stati dell’ordine salvati nel gestionale.");
    } catch (error) { notify(error.message); if (control.isConnected) control.disabled = false; }
  }
  else if (action === "ecommerce-customer") openEcommerceCustomer(Number(id));
  else if (action === "purchase-document") openPurchaseDocument(Number(id));
  else if (action === "sort-article-perfume") {
    articlePerfumeOrder = articlePerfumeOrder === "ascending" ? "descending" : "ascending";
    renderSearchResults();
    document.querySelector('[data-action="sort-article-perfume"]')?.focus();
  }
  else if (action === "sort-document-number") {
    sortDocumentsByNumber = true;
    renderSearchResults();
    document.querySelector('[data-action="sort-document-number"]')?.focus();
  }
  else if (action === "sort-purchase-date") {
    purchaseDateOrder = purchaseDateOrder === "ascending" ? "descending" : "ascending";
    renderSearchResults();
    document.querySelector('[data-action="sort-purchase-date"]')?.focus();
  } else if (action === "clear-purchase-date") {
    purchaseDate = "";
    document.querySelector("#purchase-date").value = "";
    renderSearchResults();
  }
  else if (action === "stock-value") openStockValue();
  else if (action === "menu") {
    navOpen = !navOpen;
    document.querySelector("#sidebar").classList.toggle("open", navOpen);
    control.setAttribute("aria-expanded",navOpen);
    control.innerHTML = icon(navOpen ? "close" : "menu");
  } else if (action === "close") { if (privateSaleDraft) restorePrivateSale(false); else if (supplierPurchaseDraft) restoreSupplierPurchase(false); else dialog.close(); }
  else if (action === "open-archives" && section() === "archives") openArchives();
  else if (action === "open-equipment-list") {
    const draft = new FormData(dialog.querySelector('form[data-form="equipment"]'));
    modal("equipment-list");
    const form = dialog.querySelector('form[data-form="equipment-list"]');
    for (const field of ["data","supplier_id","description","amount","notes"]) {
      form.elements[field].value = draft.get(field) ?? "";
    }
    form.elements.description.focus();
  } else if (action === "add-equipment-line") {
    const lines = dialog.querySelector(".equipment-lines tbody");
    if (lines.rows.length >= 50) return notify("Puoi inserire fino a 50 righe per lista.");
    lines.insertAdjacentHTML("beforeend",equipmentLine());
    lines.lastElementChild.querySelector("input").focus();
  } else if (action === "remove-equipment-line") {
    const row = control.closest("tr");
    if (row.parentElement.rows.length <= 1) return notify("La lista deve contenere almeno un attrezzo.");
    row.remove();
    dialog.querySelector('[data-action="add-equipment-line"]').focus();
  } else if (action === "open-private-sale-list") {
    const draft = formData(dialog.querySelector("form"));
    modal("private-sale-list");
    const form = dialog.querySelector("form");
    form.elements.data.value = draft.data;
    form.elements.client_id.value = draft.client_id || "";
    form.elements.notes.value = draft.notes || "";
    form.querySelector('[name="perfume_id"]').value = draft.perfume_id || "";
    form.querySelector('[name="amount"]').value = draft.amount || "";
    form.querySelector('[name="quantity"]').value = draft.quantity || "1";
    updatePreview();
  } else if (action === "add-private-sale-line") {
    const lines = dialog.querySelector(".private-sale-lines tbody");
    if (lines.rows.length >= 50) return notify("Puoi inserire fino a 50 righe per lista.");
    lines.insertAdjacentHTML("beforeend",privateSaleLine());
    lines.lastElementChild.querySelector("select").focus();
    updatePreview();
  } else if (action === "remove-private-sale-line") {
    const row = control.closest("tr");
    if (row.parentElement.rows.length <= 1) return notify("La vendita deve contenere almeno una riga.");
    row.remove();
    updatePreview();
  } else if (action === "simulate-production-list") {
    await simulateProductionList(control);
  } else if (action === "add-production-line") {
    clearProductionSimulation();
    const lines = dialog.querySelector(".production-lines tbody");
    if (lines.rows.length >= 50) return notify("Puoi inserire fino a 50 righe per lista.");
    lines.insertAdjacentHTML("beforeend",productionLine(dialog.querySelector("form").dataset.form === "unload-list"));
    lines.lastElementChild.querySelector("select").focus();
  } else if (action === "remove-production-line") {
    clearProductionSimulation();
    const row = control.closest("tr");
    if (row.parentElement.rows.length <= 1) return notify("La lista deve contenere almeno una riga.");
    row.remove();
    dialog.querySelector('[data-action="add-production-line"]').focus();
  } else if (action === "add-purchase-line") {
    const lines = dialog.querySelector(".purchase-lines tbody");
    if (lines.rows.length >= 50) return notify("Puoi inserire fino a 50 righe per lista.");
    lines.insertAdjacentHTML("beforeend",purchaseLine());
    lines.lastElementChild.querySelector("select").focus();
  } else if (action === "remove-purchase-line") {
    const row = control.closest("tr");
    if (row.parentElement.rows.length <= 1) return notify("L’acquisto deve contenere almeno una riga.");
    row.remove();
    dialog.querySelector('[data-action="add-purchase-line"]').focus();
  } else if (action === "add-line") {
    const lines = dialog.querySelector("#recipe-lines");
    if (lines.children.length >= 100) return;
    lines.insertAdjacentHTML("beforeend",recipeLine());
    lines.lastElementChild.querySelector("select").focus();
  } else if (action === "remove-line") {
    if (dialog.querySelectorAll(".recipe-line").length > 1) {
      control.closest(".recipe-line").remove();
      updatePreview();
      dialog.querySelector('[data-action="add-line"]').focus();
    } else notify("La distinta deve contenere almeno un articolo.");
  } else if (action === "shopify-sync") await syncShopify();
  else if (action === "refresh") await refresh();
  else if (action === "logout") {
    try { await request("logout",{}); renderLogin(); }
    catch (error) { notify(error.message); }
  } else if (action === "ledger") await openLedger(Number(id));
  else if (action === "step-perfume") {
    const form = dialog.querySelector('form[data-form="perfume"]');
    if (!id || !form || form.querySelector('[type="submit"]').disabled) return;
    if (form.dataset.initialFields !== perfumeFormSnapshot(form)
      && !window.confirm("Ci sono modifiche da salvare. Passare a un altro profumo senza salvarle?")) return;
    modal("perfume",Number(id),!dialog.querySelector("#recipe-equivalences").hidden);
    const steps = [...dialog.querySelectorAll(".perfume-step")];
    const nextFocus = steps[control.textContent.trim() === "‹" ? 0 : 1];
    (nextFocus?.disabled ? steps.find(step => !step.disabled) : nextFocus)?.focus();
  }
  else if (action === "toggle-equivalences") {
    const panel = dialog.querySelector("#recipe-equivalences");
    const trigger = dialog.querySelector(".dialog-actions [data-action='toggle-equivalences']");
    panel.hidden = !panel.hidden;
    trigger.setAttribute("aria-expanded",String(!panel.hidden));
    if (panel.hidden) trigger.focus();
    else if (matchMedia("(max-width: 900px)").matches) panel.scrollIntoView({block:"nearest"});
  }
  else if (action === "show-recipe-copy") {
    const picker = dialog.querySelector("#recipe-copy-picker");
    picker.hidden = !picker.hidden;
    control.setAttribute("aria-expanded",String(!picker.hidden));
    if (!picker.hidden) picker.querySelector("select")?.focus();
  }
  else if (action === "confirm-article-delete") confirmArticleDelete(Number(id));
  else if (action === "confirm-private-cash") {
    const item = state.cash.find(row=>row.id===Number(id));
    if (!item) return;
    dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Eliminare il movimento?</h2></div><form data-form="delete-private-cash" data-id="${item.id}"><div class="dialog-content"><p>${item.kind === "sale" ? "Vendita privata · "+escape(item.name) : (item.direction === "in" ? "Entrata" : "Uscita")} · ${euro(item.amount)}</p><p>${item.kind === "sale" ? "La vendita e l’eventuale entrata collegata in Bilancio saranno eliminate. I saldi di Cassa Cash e Bilancio saranno ricalcolati." : "Il saldo della Cassa Cash sarà ricalcolato automaticamente."}</p><p class="form-error" role="alert" hidden></p></div><div class="dialog-actions">${button("Annulla","close")}<button class="button article-delete" type="submit">Conferma eliminazione</button></div></form>`;
    if (!dialog.open) dialog.showModal();
  }
  else if (action === "pass-ecommerce") {
    const item = state["ecommerce-sales"].find(order => order.id === Number(id));
    if (!item) return;
    dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Passa in Gestione Bilancio</h2></div>
      <form data-form="pass-ecommerce-balance" data-id="${item.id}"><div class="dialog-content">
      <div class="delete-summary"><strong>${escape(item.number)} · ${ecommerceMoney(item.total,item.currency)}</strong>
      <small>${shortDate(item.occurred_on)} · ${escape(item.customer_name || item.customer_email || "Cliente Shopify")}</small></div>
      <p>Verrà creata un’ENTRATA con il cliente nella descrizione e il numero d’ordine in N.ORD-SHOPI.</p>
      ${item.payment_status === "PENDING" ? '<p><strong>Il pagamento Shopify risulta ancora in attesa.</strong></p>' : ""}
      <p class="form-error" role="alert" hidden></p></div><div class="dialog-actions">${button("Annulla","close")}
      <button class="button primary" type="submit">Conferma PASSA</button></div></form>`;
    if (!dialog.open) dialog.showModal();
  }
  else if (action === "confirm-balance") {
    const item = state.balance.find(row=>row.id === Number(id));
    if (!item) return;
    dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Eliminare il movimento?</h2></div>
      <form data-form="delete-balance-movement" data-id="${item.id}"><div class="dialog-content">
      <p>${shortDate(item.occurred_on)} · ${item.direction === "in" ? "Entrata" : "Uscita"} · <strong>${euro(item.amount)}</strong></p>
      <p>${escape(item.description)}</p><p>Il saldo sarà ricalcolato automaticamente.</p><p class="form-error" role="alert" hidden></p></div>
      <div class="dialog-actions">${button("Annulla","close")}<button class="button article-delete" type="submit">Conferma eliminazione</button></div></form>`;
    if (!dialog.open) dialog.showModal();
  }
  else if (action === "confirm-market") {
    const item = state.market.find(row=>row.id === Number(id));
    if (!item) return;
    dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Eliminare la scheda mercato?</h2></div>
      <form data-form="delete-market-record" data-id="${item.id}"><div class="dialog-content">
      <p>${shortDate(item.occurred_on)} · <strong>${escape(item.name)}</strong></p><p>La scheda e i PDF allegati saranno rimossi dall’archivio.</p>
      <p class="form-error" role="alert" hidden></p></div><div class="dialog-actions">${button("Annulla","close")}
      <button class="button article-delete" type="submit">Conferma eliminazione</button></div></form>`;
    if (!dialog.open) dialog.showModal();
  }
  else if (action === "confirm-sponsored-note") {
    const item = state["sponsored-notes"].find(row=>row.id===Number(id));
    if (!item) return;
    dialog.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">Eliminare la nota?</h2></div><form data-form="delete-sponsored-note" data-id="${item.id}"><div class="dialog-content"><p>${shortDate(item.occurred_on)} · ${escape(item.subject)}</p><p class="form-error" role="alert" hidden></p></div><div class="dialog-actions">${button("Annulla","close")}<button class="button article-delete" type="submit">Conferma eliminazione</button></div></form>`;
    if (!dialog.open) dialog.showModal();
  }
  else if (action === "confirm-client-delete") confirmContactDelete("client",Number(id));
  else if (action === "confirm-customer-delete") confirmContactDelete("customer",Number(id));
  else if (action === "confirm-supplier-delete") confirmContactDelete("supplier",Number(id));
  else if (action === "edit-movement") editMovement(Number(id));
  else if (action === "confirm-movement") confirmMovement(Number(id));
  else modal(action,Number(id));
});

function renderSearchResults() {
  const key = section();
  document.querySelector("#results").innerHTML = table(key,filtered(key));
  updateCount();
}

function updateCount() {
  const count = document.querySelector("#count");
  if (count) {
    const matches = filtered(section());
    const total = matches.length;
    const orderSummary = document.querySelector("#ecommerce-summary");
    if (orderSummary) orderSummary.innerHTML = ecommerceSummary(matches);
    count.textContent = total === 1 ? "1 voce" : number.format(total) + " voci";
    const saleSummaries = document.querySelectorAll("#private-sales-total strong, #private-sales-total-bottom strong");
    if (saleSummaries.length) {
      const totalSales = stockMoney(matches.reduce((sum,item) => sum + BigInt(item.amount),0n) * BigInt(scale));
      saleSummaries.forEach(summary => summary.textContent = totalSales);
    }
    const perfumeTotals = document.querySelector("#perfume-stock-totals");
    if (perfumeTotals) {
      perfumeTotals.querySelector("[data-total-cost]").textContent = stockMoney(matches.reduce((sum,item) => sum + perfumeStockCost(item),0n),purchaseDivisor * BigInt(scale));
      perfumeTotals.querySelector("[data-total-sale]").textContent = stockMoney(matches.reduce((sum,item) => sum + BigInt(item.price) * BigInt(item.stock),0n));
    }
    const equipment = document.querySelector("#equipment-total strong");
    if (equipment) {
      const amount = matches.reduce((sum,item) => sum + BigInt(item.amount),0n);
      equipment.textContent = stockMoney(amount * BigInt(scale));
    }
    const summary = document.querySelector("#purchase-search-total");
    if (summary) {
      summary.hidden = !query.trim() && !purchaseDate;
      if (!summary.hidden) {
        const amount = matches.reduce((sum,item) => sum + item.amount,0);
        summary.textContent = "Totale ricerca · " + saleMoney.format(amount / scale);
      }
    }
  }
}
document.addEventListener("change", event => {
  if (event.target.closest(".production-lines")) clearProductionSimulation();
  if (event.target.name === "vat_rate" && dialog.contains(event.target)) updatePreview();
  if (event.target.matches(".perfume-photo-input") && event.target.files[0]) {
    void updatePerfumePhoto(event.target.closest("[data-photo-editor]"),event.target.files[0]);
    return;
  }
  if (event.target.name === "analysis-perfume") showAnalysis(event.target);
  if (event.target.matches('.purchase-lines select[name="article"]')) {
    const row = event.target.closest("tr");
    const item = article(Number(event.target.value));
    const perfume = state.perfumes.find(entry => entry.id === item?.scentora_perfume_id);
    row.querySelector("[data-purchase-code]").textContent = item?.code ?? "";
    row.querySelector("[data-purchase-perfume]").textContent = perfume?.name ?? "";
    row.querySelector("[data-purchase-unit]").textContent = item ? unit(item.unit) : "";
    row.querySelector("[data-purchase-cost]").textContent = item ? unitEuro(item.cost) : "";
  }
  if (!event.target.matches('#recipe-copy-picker select[name="recipeSource"]')) return;
  const lines = recipe(Number(event.target.value));
  if (!lines.length) return;
  dialog.querySelector("#recipe-lines").innerHTML = lines.map(line => recipeLine(line)).join("");
  event.target.value = "";
  const picker = dialog.querySelector("#recipe-copy-picker");
  const trigger = dialog.querySelector('[data-action="show-recipe-copy"]');
  picker.hidden = true;
  trigger.setAttribute("aria-expanded","false");
  trigger.focus();
  updatePreview();
  notify("Distinta caricata nella scheda. Premi Salva per confermare.");
});

document.addEventListener("input", event => {
  if (event.target.closest(".production-lines")) clearProductionSimulation();
  if (event.target.id === "search" || event.target.id === "purchase-date") {
    if (event.target.id === "search") query = event.target.value;
    else purchaseDate = event.target.value;
    renderSearchResults();
  }
  if (dialog.contains(event.target)) updatePreview();
});
window.addEventListener("hashchange", () => {
  if (!state) return;
  query = "";
  purchaseDate = "";
  navOpen = false;
  render();
  document.querySelector("#main").focus();
  window.scrollTo(0,0);
});
refresh();

let supplierPurchaseDraft = null;
function restoreSupplierPurchase(created) {
  const draft = supplierPurchaseDraft;
  if (!draft) return;
  supplierPurchaseDraft = null;
  dialog.innerHTML = draft.html;
  for (const [index,value] of draft.values.entries()) {
    const field = dialog.querySelectorAll("input,select,textarea")[index];
    if (field) field.value = value;
  }
  const supplier = created ? state.suppliers.find(item => !draft.ids.includes(item.id)) : null;
  const select = dialog.querySelector('select[name="contact"]');
  select.innerHTML = options(state.suppliers, supplier?.id ?? Number(draft.contact)) + '<option value="__create_supplier__">+ CREA FORNITORE</option>';
  if (!dialog.open) dialog.showModal();
  updatePreview();
}
document.addEventListener("change", event => {
  const control = event.target;
  if (!(control instanceof HTMLSelectElement) || control.name !== "contact" || control.value !== "__create_supplier__") return;
  const form = control.closest("form");
  if (!["purchase","edit-purchase"].includes(form?.dataset.form)) return;
  supplierPurchaseDraft = {html:dialog.innerHTML,values:[...dialog.querySelectorAll("input,select,textarea")].map(field => field.value),ids:state.suppliers.map(item=>item.id),contact:""};
  modal("supplier");
});
dialog.addEventListener("cancel", event => { if (supplierPurchaseDraft) {event.preventDefault();restoreSupplierPurchase(false);} });

let privateSaleDraft = null;
function restorePrivateSale(created) {
  const draft = privateSaleDraft;
  if (!draft) return;
  privateSaleDraft = null;
  dialog.innerHTML = draft.html;
  [...dialog.querySelectorAll("input,select,textarea")].forEach((field,index)=>field.value=draft.values[index]);
  const client = created ? state.clients.find(item=>!draft.ids.includes(item.id)) : null;
  dialog.querySelector('select[name="client_id"]').innerHTML = options(state.clients,client?.id) + '<option value="__create_client__">+ CREA CLIENTE</option>';
  if (!dialog.open) dialog.showModal();
}
document.addEventListener("change",event=>{
  const field=event.target;
  if (!(field instanceof HTMLSelectElement) || field.name!=="client_id" || field.value!=="__create_client__") return;
  privateSaleDraft={html:dialog.innerHTML,values:[...dialog.querySelectorAll("input,select,textarea")].map(f=>f.value),ids:state.clients.map(c=>c.id)};
  modal("client");
});
dialog.addEventListener("cancel",event=>{if(privateSaleDraft){event.preventDefault();restorePrivateSale(false);}});




