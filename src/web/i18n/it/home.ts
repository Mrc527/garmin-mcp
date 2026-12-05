import type en from "../en/home.js";

/** Translations (it): home. Every key of ../en/home.ts, the same placeholders and markup. */
export default {
  // Page
  "home.title": "I tuoi dati Garmin nel tuo assistente IA",
  "home.description": "Collega Claude, ChatGPT e altre app di IA al tuo account Garmin. Fai domande su attività, sonno, recupero e salute quotidiana.",

  // Buttons (hero and the end of the page)
  "home.signIn": "Accedi",
  "home.requestAccess": "Richiedi l'accesso",
  "home.createAccount": "Crea un account",

  // Hero
  "home.hero.title": "Il tuo allenamento Garmin, dentro il tuo assistente IA.",
  "home.hero.lead": "Fai domande su attività, carico di allenamento, sonno, recupero e passi quotidiani nelle app di IA che usi già. Ti colleghi una volta sola, poi basta chiedere.",
  "home.hero.worksWith": "Funziona con Claude, ChatGPT, Gemini, Codex, Cursor, VS Code e altre app di IA",

  // Video (only shown when a video exists; there is none yet)
  "home.video.title": "Guardalo in azione",
  "home.video.text": "Un breve video su cosa può fare MCP for Garmin e su come configurarlo.",
  "home.video.inEnglish": "Questo video è in inglese.",
  "home.video.unsupported": "Il tuo browser non può riprodurre questo video. In alternativa, <a href=\"{url}\">scaricalo</a>.",

  // What you can do
  "home.features.title": "Cosa puoi fare",
  "home.features.lead": "Chiedi con parole tue e la tua app di IA trova la risposta nei tuoi dati Garmin.",
  "home.workouts.name": "Attività",
  "home.workouts.text": "Trova e leggi le tue attività con tempo, distanza, passo, frequenza cardiaca, dislivello positivo e frazioni. Guarda la frequenza cardiaca o l'altitudine lungo il percorso e scarica un'attività come file.",
  "home.health.name": "Sonno, frequenza cardiaca e recupero",
  "home.health.text": "Scopri quanto e come hai dormito, lo stress e il tuo recupero durante la giornata, la frequenza cardiaca 24 ore su 24, la variabilità della frequenza cardiaca e la body battery.",
  "home.daily.name": "Attività quotidiana",
  "home.daily.text": "Scopri i passi e la distanza di ogni giorno, le calorie bruciate, il peso, il tuo VO2max attuale e la tua età di forma attuale.",
  "home.stats.title": "Il carico di allenamento a colpo d'occhio",
  "home.stats.text": "Tempo, distanza, dislivello ed energia per settimana, mese, anno o sport, le tue attività più lunghe per durata e per distanza, e il tempo di recupero suggerito dal tuo orologio, in unità metriche o imperiali.",
  "home.anyApp.title": "Funziona con ogni app di IA",
  "home.anyApp.text": "Si basa sul Model Context Protocol (MCP), lo standard aperto che le app di IA usano per collegarsi a strumenti e dati. Qualsiasi app compatibile può collegarsi e un solo account vale per tutte.",
  "home.control.title": "Hai sempre il controllo",
  "home.control.text": "Vedi tutte le app collegate e revocane l'accesso con un clic. Segui ogni richiesta nel registro delle attività in tempo reale, e controlla nelle impostazioni del tuo account quali app di IA possono usare i tuoi dati.",
  "home.features.note": "I valori di frequenza cardiaca, sonno e recupero vengono dal tuo orologio. Non sono consigli medici.",

  // Try asking
  "home.examples.title": "Prova a chiedere",
  "home.examples.lead": "Qualche idea per iniziare. La tua app di IA sceglie da sola gli strumenti giusti.",
  "home.examples.month": "Quanto mi sono allenato questo mese rispetto al mese scorso?",
  "home.examples.sleep": "Come ho dormito questa settimana, e com'è il mio recupero?",
  "home.examples.longest": "Qual è stata la mia uscita in bici più lunga quest'anno?",
  "home.examples.steps": "Quanti passi ho fatto ogni giorno la settimana scorsa?",
  "home.examples.vo2max": "Come è cambiato il mio VO2max negli ultimi tre mesi?",
  "home.examples.calories": "Quante calorie ho bruciato ogni giorno questa settimana?",

  // How it works
  "home.how.title": "Come funziona",
  "home.how.lead": "La configurazione richiede pochi minuti e va fatta una sola volta.",
  "home.how.step1.titleRequest": "Richiedi l'accesso",
  "home.how.step1.titleCreate": "Crea un account",
  "home.how.step1.titleClosed": "Ottieni un account",
  "home.how.step1.request": "Invia una breve richiesta. Quando l'amministratore la approva, puoi accedere.",
  "home.how.step1.open": "Registrati su questo server con il tuo indirizzo e-mail e una nuova password. Questo account non è il tuo account Garmin.",
  "home.how.step1.invite": "Registrati con il tuo indirizzo e-mail e il codice di invito che hai ricevuto dall'amministratore.",
  "home.how.step1.closed": "Le registrazioni su questo server sono chiuse. Chiedi un account all'amministratore.",
  "home.how.step2.title": "Collega il tuo account Garmin",
  "home.how.step2.connect": "Crea una chiave API personale su connect.garmin.com (Impostazioni, Token API personale) e incollala nella pagina del tuo account. La tua password Garmin non arriva mai a questo server.",
  "home.how.step3.title": "Collega la tua app di IA",
  "home.how.step3.text": "Aggiungi questo server alla tua app di IA, poi accedi e consenti l'accesso quando l'app te lo chiede. Nella pagina del tuo account trovi link per il collegamento con un clic e istruzioni passo passo per le app più comuni.",
  "home.how.address": "L'indirizzo di questo server per la tua app di IA:",
  "home.how.copy": "Copia",

  // Privacy and security
  "home.privacy.title": "Privacy e sicurezza",
  "home.privacy.lead": "Progettato perché il tuo account Garmin resti tuo e tu possa vedere cosa succede.",
  "home.privacy.noPassword.title": "La tua password Garmin rimane da Garmin",
  "home.privacy.noPassword.text": "Crei una chiave API personale su connect.garmin.com, e questo server la scambia con token di accesso di breve durata. Non vede mai la tua password Garmin. Puoi rimuovere la chiave in qualsiasi momento nella pagina del tuo account.",
  "home.privacy.encrypted.title": "Memorizzato in forma crittografata",
  "home.privacy.encrypted.text": "La tua chiave API personale viene cifrata con AES-256-GCM prima di essere salvata, e solo questo server può rileggerla.",
  "home.privacy.passThrough.title": "I tuoi dati di allenamento non vengono conservati qui",
  "home.privacy.passThrough.text": "Le tue attività, il sonno e gli altri dati sulla salute passano tra Garmin e la tua app di IA e non vengono memorizzati su questo server. Il registro delle attività conserva solo quale app ha usato quale strumento, quando, per quanto tempo e se ha funzionato.",
  "home.privacy.readOnly.title": "Sola lettura per progettazione",
  "home.privacy.readOnly.text": "L'API personale di Garmin permette solo la lettura. La tua app di IA può consultare i tuoi dati, ma non può modificare né eliminare nulla nel tuo account Garmin.",
  "home.privacy.approve.title": "Approvi tu ogni app",
  "home.privacy.approve.text": "Ogni app di IA deve essere approvata da te prima di potersi collegare, e puoi revocarne l'accesso in qualsiasi momento.",
  "home.privacy.more": "Tutti i dettagli sono nell'<a href=\"/privacy\">informativa sulla privacy</a> e nelle <a href=\"/terms\">condizioni d'uso</a>.",

  // Questions and answers
  "home.faq.title": "Domande e risposte",
  "home.faq.official.q": "È un servizio ufficiale di Garmin?",
  "home.faq.official.a": "No. MCP for Garmin è un progetto open source indipendente. Usa l'API personale ufficiale di Garmin Cloud, ma non è realizzato né approvato da Garmin e non è affiliato a Garmin.",
  "home.faq.sync.q": "Perché manca la mia ultima attività?",
  "home.faq.sync.a": "La tua app di IA vede ciò che c'è nel tuo account Garmin. Prima sincronizza l'orologio con la Garmin App: nuove attività, sonno e attività giornaliera compaiono dopo la sincronizzazione.",
  "home.faq.watches.q": "Quali orologi funzionano?",
  "home.faq.watches.a": "Gli orologi che si sincronizzano con la Garmin App. Cosa puoi chiedere dipende da cosa registra il tuo orologio: ad esempio, per sonno, recupero e frequenza cardiaca 24 ore su 24 serve un orologio che li misuri.",
  "home.faq.garminPassword.q": "Questo sito vede la mia password Garmin?",
  "home.faq.garminPassword.a": "No. Crea una chiave API personale su connect.garmin.com e incollala nella pagina del tuo account. La chiave viene salvata cifrata, e puoi rimuoverla da questo server in qualsiasi momento (smette di funzionare su Garmin solo se la elimini lì).",
  "home.faq.keyExpiry.q": "La mia chiave scade?",
  "home.faq.keyExpiry.a": "Sì. Le chiavi API personali di Garmin scadono dopo 30, 90, 180 o 365 giorni. Quando la tua scade, questo server avvisa le tue app di IA, e tu incollerai una nuova chiave nella pagina del tuo account.",
  "home.faq.changes.q": "Può l'app di IA modificare qualcosa nel mio account Garmin?",
  "home.faq.changes.a": "No. L'API personale permette solo la lettura: la tua app di IA può consultare le tue attività, il sonno e i tuoi dati sulla salute, ma non può modificare né eliminare nulla. Gestisci i tuoi dati nella Garmin App.",
  "home.faq.medical.q": "È un consiglio medico?",
  "home.faq.medical.a": "No. Frequenza cardiaca, sonno, recupero e altri valori vengono dal tuo orologio, e la tua app di IA li spiega con parole sue. Non sono consigli medici. Per la tua salute chiedi a un medico.",
  "home.faq.data.q": "Cosa memorizza questo sito su di me?",
  "home.faq.data.a": "Solo ciò che serve per funzionare: il tuo indirizzo e-mail, un hash della tua password, il tuo nome utente Garmin, la tua chiave API personale cifrata e un registro di quali strumenti sono stati usati e quando. Le tue attività e i dati sulla salute vengono presi da Garmin quando la tua app di IA li chiede, e non vengono memorizzati. Tutti i dettagli sono nell'<a href=\"/privacy\">informativa sulla privacy</a>.",
  "home.faq.data.aAnalytics": "A parte le statistiche sulle visite alle pagine del sito (vedi l'informativa sulla privacy), solo ciò che serve per funzionare: il tuo indirizzo e-mail, un hash della tua password, il tuo nome utente Garmin, la tua chiave API personale cifrata e un registro di quali strumenti sono stati usati e quando. Le tue attività e i dati sulla salute vengono presi da Garmin quando la tua app di IA li chiede, e non vengono memorizzati. Tutti i dettagli sono nell'<a href=\"/privacy\">informativa sulla privacy</a>.",
  "home.faq.data.aAnalyticsMcp": "A parte le statistiche sulle visite alle pagine del sito e sull'uso tramite le app di IA (vedi l'informativa sulla privacy), solo ciò che serve per funzionare: il tuo indirizzo e-mail, un hash della tua password, il tuo nome utente Garmin, la tua chiave API personale cifrata e un registro di quali strumenti sono stati usati e quando. Le tue attività e i dati sulla salute vengono presi da Garmin quando la tua app di IA li chiede, e non vengono memorizzati. Tutti i dettagli sono nell'<a href=\"/privacy\">informativa sulla privacy</a>.",
  "home.faq.apps.q": "Con quali app di IA funziona?",
  "home.faq.apps.a": "Qualsiasi app in grado di collegarsi a un server MCP remoto con accesso tramite OAuth, ad esempio Claude, ChatGPT, Gemini, Codex, Cursor, VS Code, Le Chat e Perplexity. Alcune app offrono i connettori personalizzati solo con determinati piani, in alcuni Paesi o attivando un'impostazione per sviluppatori. Nella pagina del tuo account trovi istruzioni passo passo per ogni app.",
  "home.faq.operator.q": "Chi gestisce questo server?",
  "home.faq.operator.a": "Questo server è gestito dal suo amministratore, che decide chi può avere un account. I tuoi dati Garmin passano attraverso il server, quindi usane uno gestito da qualcuno di cui ti fidi. Il codice è open source, quindi chiunque può verificare cosa fa.",

  // End of the page
  "home.cta.title": "Porta i tuoi dati Garmin nel tuo assistente IA",
  "home.cta.request": "Invia una richiesta oggi stesso. Una volta approvata, potrai collegare la tua prima app di IA in pochi minuti.",
  "home.cta.open": "Crea il tuo account e collega la tua prima app di IA in pochi minuti.",
  "home.cta.invite": "Hai un codice di invito? Crea il tuo account e collega la tua prima app di IA in pochi minuti.",
  "home.cta.closed": "Accedi con il tuo account per collegare la tua app di IA.",
} satisfies Record<keyof typeof en, string>;
