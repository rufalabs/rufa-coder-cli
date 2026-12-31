/** Labelled messages for the new-task check: the work so far, and what the user says next. */
export const sessions = {
  login: {
    title: "Fix login redirect loop",
    recent: [
      "The login page redirects in a loop after I sign in, please fix it",
      "It still happens in Safari",
      "Good, now the cookie is set. Can you clean up the middleware?",
    ],
  },
  rechnung: {
    title: "Rechnungs-PDF mit MwSt.",
    recent: [
      "Die Rechnung als PDF zeigt die falsche Mehrwertsteuer an",
      "Bitte auch für Kunden aus Luxemburg 17 % rechnen",
      "Super, die Summen stimmen jetzt",
    ],
  },
  recherche: {
    title: "Recherche de produits lente",
    recent: [
      "La recherche de produits prend plus de 5 secondes, trouve pourquoi",
      "Ajoute un index sur le nom du produit",
      "C'est mieux, environ 200 ms maintenant",
    ],
  },
  kalenner: {
    title: "Kalenner: falsch Auerzäiten",
    recent: [
      "De Kalenner weist d'Rendez-vousen eng Stonn ze spéit",
      "Et ass nëmmen am Summer falsch, wahrscheinlech d'Summerzäit",
      "Merci, elo stëmmt et",
    ],
  },
} as const

type Case = {
  readonly language: "en" | "de" | "fr" | "lb"
  readonly session: keyof typeof sessions
  readonly isNew: boolean
  readonly message: string
}

const group = (language: Case["language"], session: Case["session"], isNew: boolean, messages: string[]) =>
  messages.map((message): Case => ({ language, session, isNew, message }))

export const cases: ReadonlyArray<Case> = [
  ...group("en", "login", true, [
    "Different topic: write a Python script that converts our CSV price list to JSON",
    "Now let's build the landing page for the summer campaign with three pricing cards",
    "Can you set up a Dockerfile for the image resizing service?",
    "New task: translate the README into Spanish",
    "Please write a blog post about our new office in Berlin",
  ]),
  ...group("en", "login", false, [
    "Now add a test for the redirect so it doesn't come back",
    "Commit this and open a pull request",
    "Why did you change the SameSite attribute?",
    "It also happens when I log out, same loop",
    "Undo the last change, that broke the sign-up page",
    "Can you do the same cleanup in the admin middleware?",
    "Great, please update the changelog with what we did",
    "Run the whole test suite again and show me the failures",
  ]),
  ...group("de", "rechnung", true, [
    "Anderes Thema: Erstelle bitte ein Skript, das unsere Datenbank jede Nacht sichert",
    "Jetzt bauen wir eine neue Startseite für den Hundesalon mit Bildergalerie",
    "Schreib mir eine Stellenanzeige für einen Backend-Entwickler",
    "Neue Aufgabe: Richte ESLint und Prettier im Repo der mobilen App ein",
    "Kannst du ein kleines Snake-Spiel in JavaScript programmieren?",
  ]),
  ...group("de", "rechnung", false, [
    "Füge bitte noch die Steuernummer unten auf der Seite ein",
    "Mach daraus bitte einen Commit mit einer guten Beschreibung",
    "Und wie wird bei Kunden aus der Schweiz gerechnet?",
    "Das Logo ist jetzt verschoben, bitte korrigieren",
    "Schreib noch Tests für die Berechnung der Mehrwertsteuer",
    "Dasselbe brauchen wir auch für die Gutschriften",
    "Warum rundest du hier auf zwei Stellen?",
    "Kannst du die Änderungen noch einmal zusammenfassen?",
  ]),
  ...group("fr", "recherche", true, [
    "Autre sujet : écris un script qui envoie un e-mail de bienvenue aux nouveaux employés",
    "Maintenant, crée une application météo en React avec les prévisions sur 5 jours",
    "Nouvelle tâche : traduis les conditions générales en allemand",
    "Peux-tu configurer l'intégration continue du dépôt de l'application mobile ?",
    "Rédige une présentation de l'entreprise pour les investisseurs",
  ]),
  ...group("fr", "recherche", false, [
    "Ajoute aussi un test de performance pour cette requête",
    "Et si on cherche avec des accents, est-ce que ça marche toujours ?",
    "Fais un commit avec ces modifications s'il te plaît",
    "Pourquoi as-tu choisi un index GIN ?",
    "Il y a une erreur quand le champ de recherche est vide",
    "Fais la même chose pour la recherche des clients",
    "Annule la dernière modification, les résultats sont faux",
    "Montre-moi le plan d'exécution avant et après",
  ]),
  ...group("lb", "kalenner", true, [
    "Aneren Thema: schreif mir e Skript, dat all Nuecht e Backup vun der Datebank mécht",
    "Elo wëll ech eng nei Websäit fir de Fussballclub, mat Tabell a Fotoen",
    "Nei Aufgab: iwwersetz d'Dokumentatioun op Englesch",
    "Kanns du mir e Programm schreiwen, dat Rechnungen aus PDFen ausliest?",
    "Schreif eng Annonce fir eng nei Plaz am Support",
  ]),
  ...group("lb", "kalenner", false, [
    "Maach nach en Test fir d'Summerzäit derbäi",
    "Kanns du dat och fir déi widderhuelend Rendez-vouse maachen?",
    "Maach w.e.g. e Commit domat",
    "Firwat hues du d'Zäitzon am Code fest agebaut?",
    "Elo ass de Rendez-vous vum Méindeg verschwonnen, kuck w.e.g. no",
    "Wat geschitt, wann een aus Portugal en Termin aleet?",
    "Maach déi lescht Ännerung w.e.g. réckgängeg",
    "Weis mir nach eng Kéier, wat s du geännert hues",
  ]),
]
