// What the words on a button promise, for safari_fill_and_submit (submit-form.js): that it sends what was typed, or that it
// leaves, clears, opens or destroys something instead.
//
// A form says by itself which button submits it. These words are asked where a page leaves that open: fields that no form
// holds, two submit buttons in one form, one form around the whole page. A word that is not here means nothing: then nothing
// is pressed, and the caller is asked which button it is. A wrong press costs the person, a question costs one call. So a
// language that is missing here is no danger.
//
// `other` makes something else of a word that sends: Search by voice, Send later, Save as template, Add photo. Letters
// outside ASCII are written as escapes, with the meaning of the words in front of them.
const LANGUAGES = {
  // The first word says what the button does: "Send message", "Log in to your account".
  first: [
    // English.
    {
      sends: "send|submit|save|search|next|continue|proceed|log ?(?:in|on)|sign ?(?:in|up)|join|subscribe|register|post|reply|" +
        "comment|add|create|update|apply|confirm|publish|finish|ask|(?:reset|change|set)(?: \\S+)?(?: new)? password",
      leaves: "cancel|close|clear|reset(?!.* password)|back|go back|previous|prev|delete|remove|dismiss|skip|undo|show|hide|toggle|" +
        "view|preview|open|menu|help|forgot|lost|browse|attach|upload|download|resend|log ?(?:out|off)|sign ?(?:out|off)|" +
        "discard|deactivate|disable|leave|exit|quit|unsubscribe|decline|deny|reject|refuse|revoke|erase|archive|block|report|" +
        "copy|share|print|edit|more|settings|options|not|no|never|don't|do not|x|\u00D7|\u2715|\u2716",
      other: "(?:by|with|via|using|as)(?! (?:e-?mail|phone|password))|later|template|voice|audio|camera|photos?|images?|pictures?|" +
        "videos?|files?|attachments?|link|emoji|location|another|more|row|line|field|section|column",
    },
    // French.
    {
      sends: "envoyer|valider|enregistrer|rechercher|suivant|continuer|se connecter|connexion|s'inscrire|inscription|s'abonner|" +
        "cr\u00E9er|ajouter|publier|r\u00E9pondre|confirmer|terminer",
      leaves: "annuler|fermer|retour|pr\u00E9c\u00E9dent|supprimer|effacer|d\u00E9connexion|se d\u00E9connecter|ignorer|passer|" +
        "afficher|masquer|mot de passe oubli\u00E9|ne pas|non",
      other: "avec|plus tard|fichier|photo",
    },
    // Spanish and Portuguese.
    {
      sends: "enviar|guardar|salvar|buscar|pesquisar|siguiente|seguinte|pr\u00F3ximo|avan\u00E7ar|continuar|" +
        "iniciar (?:sesi\u00F3n|sess\u00E3o)|entrar|acceder|regist?r?ar(?:-?se)?|reg\u00EDstrate|suscribirse|inscrever-se|" +
        "crear|criar|a\u00F1adir|agregar|adicionar|publicar|responder|confirmar|finalizar|concluir|actualizar|atualizar",
      leaves: "cancelar|cerrar|fechar|volver|voltar|atr\u00E1s|anterior|eliminar|excluir|borrar|apagar|quitar|remover|limpiar|" +
        "limpar|salir|sair|omitir|saltar|pular|mostrar|ocultar|no|n\u00E3o",
      other: "con|com|m\u00E1s tarde|mais tarde|archivo|arquivo|foto",
    },
    // Russian: send, save, find, search, next, continue, log in, register, subscribe, create, add, publish, reply,
    // confirm, done / cancel, close, back, delete, clear, reset, log out, skip, show, hide, forgot, not / through,
    // later, file, photo.
    {
      sends: "\u043E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u044C|\u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C|" +
        "\u043D\u0430\u0439\u0442\u0438|\u043F\u043E\u0438\u0441\u043A|\u0434\u0430\u043B\u0435\u0435|" +
        "\u043F\u0440\u043E\u0434\u043E\u043B\u0436\u0438\u0442\u044C|\u0432\u043E\u0439\u0442\u0438|" +
        "\u0432\u0445\u043E\u0434|" +
        "\u0437\u0430\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0438\u0440\u043E\u0432\u0430\u0442\u044C\u0441\u044F|" +
        "\u0440\u0435\u0433\u0438\u0441\u0442\u0440\u0430\u0446\u0438\u044F|" +
        "\u043F\u043E\u0434\u043F\u0438\u0441\u0430\u0442\u044C\u0441\u044F|\u0441\u043E\u0437\u0434\u0430\u0442\u044C|" +
        "\u0434\u043E\u0431\u0430\u0432\u0438\u0442\u044C|" +
        "\u043E\u043F\u0443\u0431\u043B\u0438\u043A\u043E\u0432\u0430\u0442\u044C|" +
        "\u043E\u0442\u0432\u0435\u0442\u0438\u0442\u044C|\u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u044C|" +
        "\u0433\u043E\u0442\u043E\u0432\u043E",
      leaves: "\u043E\u0442\u043C\u0435\u043D\u0430|\u043E\u0442\u043C\u0435\u043D\u0438\u0442\u044C|" +
        "\u0437\u0430\u043A\u0440\u044B\u0442\u044C|\u043D\u0430\u0437\u0430\u0434|" +
        "\u0443\u0434\u0430\u043B\u0438\u0442\u044C|\u043E\u0447\u0438\u0441\u0442\u0438\u0442\u044C|" +
        "\u0441\u0431\u0440\u043E\u0441\u0438\u0442\u044C|\u0432\u044B\u0439\u0442\u0438|\u0432\u044B\u0445\u043E\u0434|" +
        "\u043F\u0440\u043E\u043F\u0443\u0441\u0442\u0438\u0442\u044C|\u043F\u043E\u043A\u0430\u0437\u0430\u0442\u044C|" +
        "\u0441\u043A\u0440\u044B\u0442\u044C|\u0437\u0430\u0431\u044B\u043B\u0438|\u043D\u0435",
      other: "\u0447\u0435\u0440\u0435\u0437|\u043F\u043E\u0437\u0436\u0435|\u0444\u0430\u0439\u043B|\u0444\u043E\u0442\u043E",
    },
    // Hebrew: send, save, search, next, continue, log in, register, join, create, add, update, publish, reply, finish /
    // cancel, close, back, previous, delete, remove, clear, reset, log out, skip, show, hide, forgot, menu, help, not /
    // later, file, picture.
    {
      sends: "\u05E9\u05DC\u05D7|\u05E9\u05DC\u05D7\u05D5|\u05E9\u05DC\u05D9\u05D7\u05D4|\u05E9\u05DC\u05D9\u05D7\u05EA|" +
        "\u05E9\u05DE\u05D5\u05E8|\u05E9\u05DE\u05E8\u05D5|\u05E9\u05DE\u05D9\u05E8\u05D4|\u05E9\u05DE\u05D9\u05E8\u05EA|" +
        "\u05D7\u05E4\u05E9|\u05D7\u05E4\u05E9\u05D5|\u05D7\u05D9\u05E4\u05D5\u05E9|\u05D4\u05D1\u05D0|" +
        "\u05DC\u05E9\u05DC\u05D1 \u05D4\u05D1\u05D0|\u05D4\u05DE\u05E9\u05DA|\u05D4\u05DE\u05E9\u05D9\u05DB\u05D5|" +
        "\u05D4\u05EA\u05D7\u05D1\u05E8|\u05D4\u05EA\u05D7\u05D1\u05E8\u05D5|\u05D4\u05EA\u05D7\u05D1\u05E8\u05D5\u05EA|" +
        "\u05DB\u05E0\u05D9\u05E1\u05D4|\u05D4\u05D9\u05DB\u05E0\u05E1\u05D5|\u05D4\u05D9\u05E8\u05E9\u05DD|" +
        "\u05D4\u05E8\u05E9\u05DD|\u05D4\u05D9\u05E8\u05E9\u05DE\u05D5|\u05D4\u05E8\u05E9\u05DE\u05D4|" +
        "\u05D4\u05E6\u05D8\u05E8\u05E3|\u05D4\u05E6\u05D8\u05E8\u05E4\u05D5|\u05E6\u05D5\u05E8|\u05E6\u05E8\u05D5|" +
        "\u05D9\u05E6\u05D9\u05E8\u05EA|\u05D4\u05D5\u05E1\u05E3|\u05D4\u05D5\u05E1\u05D9\u05E4\u05D5|" +
        "\u05D4\u05D5\u05E1\u05E4\u05D4|\u05D4\u05D5\u05E1\u05E4\u05EA|\u05E2\u05D3\u05DB\u05DF|" +
        "\u05E2\u05D3\u05DB\u05D5\u05DF|\u05E4\u05E8\u05E1\u05DD|\u05E4\u05E8\u05E1\u05D5\u05DD|\u05D4\u05D2\u05D1|" +
        "\u05D4\u05E9\u05D1|\u05E1\u05D9\u05D5\u05DD|\u05D4\u05D2\u05E9|\u05D4\u05D2\u05E9\u05D4|\u05D4\u05D2\u05E9\u05EA",
      leaves: "\u05D1\u05D9\u05D8\u05D5\u05DC|\u05D1\u05D8\u05DC|\u05E1\u05D2\u05D5\u05E8|\u05E1\u05D2\u05D9\u05E8\u05D4|" +
        "\u05D7\u05D6\u05E8\u05D4|\u05D7\u05D6\u05D5\u05E8|\u05D4\u05E7\u05D5\u05D3\u05DD|" +
        "\u05DC\u05E9\u05DC\u05D1 \u05D4\u05E7\u05D5\u05D3\u05DD|\u05DE\u05D7\u05E7|\u05DE\u05D7\u05D9\u05E7\u05D4|" +
        "\u05DE\u05D7\u05D9\u05E7\u05EA|\u05D4\u05E1\u05E8|\u05D4\u05E1\u05E8\u05D4|\u05D4\u05E1\u05E8\u05EA|" +
        "\u05E0\u05E7\u05D4|\u05E0\u05D9\u05E7\u05D5\u05D9|\u05D4\u05EA\u05E0\u05EA\u05E7|" +
        "\u05D4\u05EA\u05E0\u05EA\u05E7\u05D5\u05EA|\u05D9\u05E6\u05D9\u05D0\u05D4|\u05D3\u05DC\u05D2|" +
        "\u05D3\u05D9\u05DC\u05D5\u05D2|\u05D4\u05E6\u05D2|\u05D4\u05E6\u05D2\u05EA|\u05D4\u05E1\u05EA\u05E8|" +
        "\u05D4\u05E1\u05EA\u05E8\u05EA|\u05E9\u05DB\u05D7\u05EA\u05D9|\u05E9\u05DB\u05D7\u05EA|" +
        "\u05EA\u05E4\u05E8\u05D9\u05D8|\u05E2\u05D6\u05E8\u05D4|\u05DC\u05D0|\u05DC\u05DC\u05D0",
      other: "\u05DE\u05D0\u05D5\u05D7\u05E8 \u05D9\u05D5\u05EA\u05E8|\u05E7\u05D5\u05D1\u05E5|\u05EA\u05DE\u05D5\u05E0\u05D4",
    },
    // Arabic: send, save, search, next, continue, log in, register, subscribe, join, create, add, update, confirm,
    // publish, reply / cancel, close, back, previous, delete, remove, clear, log out, skip, show, hide, forgot, menu,
    // help, not / later, file, picture.
    {
      sends: "\u0625\u0631\u0633\u0627\u0644|\u0627\u0631\u0633\u0627\u0644|\u0623\u0631\u0633\u0644|\u062D\u0641\u0638|" +
        "\u0628\u062D\u062B|\u0627\u0628\u062D\u062B|\u0627\u0644\u062A\u0627\u0644\u064A|" +
        "\u0645\u062A\u0627\u0628\u0639\u0629|\u0627\u0633\u062A\u0645\u0631\u0627\u0631|" +
        "\u062A\u0633\u062C\u064A\u0644 \u0627\u0644\u062F\u062E\u0648\u0644|\u062F\u062E\u0648\u0644|" +
        "\u0627\u0644\u062A\u0633\u062C\u064A\u0644|\u0627\u0634\u062A\u0631\u0627\u0643|\u0627\u0634\u062A\u0631\u0643|" +
        "\u0627\u0646\u0636\u0645|\u0625\u0646\u0634\u0627\u0621|\u0625\u0636\u0627\u0641\u0629|\u0623\u0636\u0641|" +
        "\u062A\u062D\u062F\u064A\u062B|\u062A\u0623\u0643\u064A\u062F|\u0646\u0634\u0631|\u0631\u062F",
      leaves: "\u0625\u0644\u063A\u0627\u0621|\u0627\u0644\u063A\u0627\u0621|\u0625\u063A\u0644\u0627\u0642|" +
        "\u0631\u062C\u0648\u0639|\u0639\u0648\u062F\u0629|\u0627\u0644\u0639\u0648\u062F\u0629|" +
        "\u0627\u0644\u0633\u0627\u0628\u0642|\u062D\u0630\u0641|\u0625\u0632\u0627\u0644\u0629|\u0645\u0633\u062D|" +
        "\u062A\u0633\u062C\u064A\u0644 \u0627\u0644\u062E\u0631\u0648\u062C|\u062E\u0631\u0648\u062C|" +
        "\u062A\u062E\u0637\u064A|\u0625\u0638\u0647\u0627\u0631|\u0625\u062E\u0641\u0627\u0621|\u0646\u0633\u064A\u062A|" +
        "\u0647\u0644 \u0646\u0633\u064A\u062A|\u0642\u0627\u0626\u0645\u0629|\u0627\u0644\u0642\u0627\u0626\u0645\u0629|" +
        "\u0645\u0633\u0627\u0639\u062F\u0629|\u0644\u0627",
      other: "\u0644\u0627\u062D\u0642\u0627|\u0645\u0644\u0641|\u0635\u0648\u0631\u0629",
    },
  ],
  // The last one does: "Nachricht senden".
  last: [
    // German.
    {
      sends: "senden|absenden|abschicken|speichern|suchen|weiter|fortfahren|anmelden|einloggen|registrieren|abonnieren|beitreten|" +
        "erstellen|anlegen|hinzuf\u00FCgen|ver\u00F6ffentlichen|posten|antworten|kommentieren|best\u00E4tigen|fertig|" +
        "aktualisieren|\u00FCbernehmen|passwort zur\u00FCcksetzen",
      leaves: "abbrechen|schlie\u00DFen|zur\u00FCck|l\u00F6schen|entfernen|abmelden|ausloggen|verwerfen|k\u00FCndigen|" +
        "\u00FCberspringen|anzeigen|einblenden|ausblenden|verbergen|vergessen|ablehnen|hochladen|herunterladen|anh\u00E4ngen|" +
        "kopieren|teilen|drucken|bearbeiten",
      other: "mit|per|nicht|nie|ohne|sp\u00E4ter|datei|bild|foto",
    },
  ],
  // No space stands between two words. What a button does is said at its beginning or at its end.
  anywhere: [
    // Japanese: send, save, search, next, go on, continue, log in, sign in, register, add, update, create, confirm,
    // done, post, reply, apply for, take part, subscribe, suffix of a verb / cancel, close, back, delete, clear, log
    // out, sign out, skip, show, hide, forgot, menu, help, stop, discard, not, without, leave / later, attach, picture,
    // photo, voice.
    {
      sends: "\u9001\u4FE1|\u4FDD\u5B58|\u691C\u7D22|\u6B21\u3078|\u9032\u3080|\u7D9A\u3051\u308B|\u7D9A\u884C|" +
        "\u30ED\u30B0\u30A4\u30F3|\u30B5\u30A4\u30F3\u30A4\u30F3|\u767B\u9332|\u8FFD\u52A0|\u66F4\u65B0|\u4F5C\u6210|" +
        "\u78BA\u8A8D|\u5B8C\u4E86|\u6295\u7A3F|\u8FD4\u4FE1|\u7533\u3057?\u8FBC\u3080?|\u53C2\u52A0|\u8CFC\u8AAD",
      leaves: "\u30AD\u30E3\u30F3\u30BB\u30EB|\u53D6\u308A?\u6D88|\u9589\u3058\u308B|\u623B\u308B|\u524D\u3078|\u524A\u9664|" +
        "\u30AF\u30EA\u30A2|\u30ED\u30B0\u30A2\u30A6\u30C8|\u30B5\u30A4\u30F3\u30A2\u30A6\u30C8|\u30B9\u30AD\u30C3\u30D7|" +
        "\u8868\u793A|\u96A0\u3059|\u5FD8\u308C|\u30E1\u30CB\u30E5\u30FC|\u30D8\u30EB\u30D7|\u4E2D\u6B62|\u7834\u68C4|" +
        "\u3057\u306A\u3044|\u305B\u305A\u306B|\u9000\u4F1A|\u89E3\u9664",
      other: "\u5F8C\u3067|\u3042\u3068\u3067|\u6DFB\u4ED8|\u753B\u50CF|\u5199\u771F|\u97F3\u58F0",
    },
    // Chinese: send, submit, save, search, next, continue, log in, register, subscribe, join, add, create, publish,
    // done, reply / cancel, close, back, delete, clear, exit, log out, skip, show, hide, forgot, help, not / later,
    // picture, voice, upload.
    {
      sends: "\u53D1\u9001|\u767C\u9001|\u50B3\u9001|\u63D0\u4EA4|\u9001\u51FA|\u50A8\u5B58|\u5132\u5B58|\u641C\u7D22|" +
        "\u641C\u5C0B|\u67E5\u8BE2|\u67E5\u8A62|\u4E0B\u4E00\u6B65|\u7EE7\u7EED|\u7E7C\u7E8C|\u767B\u5F55|\u767B\u9304|" +
        "\u767B\u5165|\u6CE8\u518C|\u8A3B\u518A|\u8BA2\u9605|\u8A02\u95B1|\u52A0\u5165|\u6DFB\u52A0|\u65B0\u589E|" +
        "\u521B\u5EFA|\u5EFA\u7ACB|\u53D1\u5E03|\u767C\u4F48|\u767C\u5E03|\u5B8C\u6210|\u56DE\u590D|\u56DE\u8986",
      leaves: "\u53D6\u6D88|\u5173\u95ED|\u95DC\u9589|\u8FD4\u56DE|\u4E0A\u4E00\u6B65|\u5220\u9664|\u522A\u9664|\u6E05\u9664|" +
        "\u6E05\u7A7A|\u9000\u51FA|\u767B\u51FA|\u6CE8\u9500|\u8A3B\u92B7|\u8DF3\u8FC7|\u8DF3\u904E|\u663E\u793A|" +
        "\u986F\u793A|\u9690\u85CF|\u96B1\u85CF|\u5FD8\u8BB0|\u5FD8\u8A18|\u5E2E\u52A9|\u5E6B\u52A9|\u4E0D",
      other: "\u7A0D\u540E|\u7A0D\u5F8C|\u56FE\u7247|\u5716\u7247|\u8BED\u97F3|\u8A9E\u97F3|\u4E0A\u4F20|\u4E0A\u50B3",
    },
  ],
};

// Alone they send. With another word they may mean anything: "Go back", "Find my location".
const ALONE = "go|done|enter|find|login|suche|recherche";
// They agree to something: to the box they stand in, or to the cookies of the page. English, Spanish, Hebrew, Arabic, Chinese.
const AGREES = "ok|okay|aceptar|\u05D0\u05D9\u05E9\u05D5\u05E8|\u0645\u0648\u0627\u0641\u0642|\u786E\u5B9A|\u78BA\u5B9A";
// To another site, or by something else than what was typed.
const OTHER_SITES = "google|facebook|apple|microsoft|github|gitlab|linkedin|twitter|discord|slack|amazon|yahoo|sso|passkey|qr";

// Of the words that leave: what only shows, fetches or gives. As the one button of a form they are what sends it.
const OPENS = "show|view|preview|open|browse|attach|upload|download|resend|unsubscribe|report|copy|share|print|edit|more|help|afficher|mostrar|\u043F\u043E\u043A\u0430\u0437\u0430\u0442\u044C|\u05D4\u05E6\u05D2|\u05D4\u05E6\u05D2\u05EA";
const OPENS_LAST = "anzeigen|hochladen|herunterladen|anh\u00E4ngen|kopieren|teilen|drucken|bearbeiten";
const OPENS_ANYWHERE = "\u8868\u793A|\u663E\u793A|\u986F\u793A";
const all = (place, side) => LANGUAGES[place].map((language) => language[side]).join("|");
const [before, after] = ["(?:^|[^\\p{L}\\p{N}])", "(?![\\p{L}\\p{N}])"];
const WORDS = {
  sends: new RegExp(`^(?:${all("first", "sends")})${after}|${before}(?:${all("last", "sends")})$|^(?:${all("anywhere", "sends")})|(?:${all("anywhere", "sends")})(?:\u3059\u308B)?$|^(?:${ALONE})$`, "u"),
  agrees: new RegExp(`^(?:${AGREES})$`, "u"),
  opens: new RegExp(`^(?:${OPENS})${after}|${before}(?:${OPENS_LAST})$|^(?:${OPENS_ANYWHERE})|(?:${OPENS_ANYWHERE})(?:\u3059\u308B)?$`, "u"),
  finds: new RegExp(`${before}(?:search|suche|buscar|rechercher|\u043F\u043E\u0438\u0441\u043A|\u05D7\u05D9\u05E4\u05D5\u05E9)${after}`, "u"),
  sites: new RegExp(`${before}(?:${OTHER_SITES})`, "gu"),
  leaves: new RegExp(`^(?:${all("first", "leaves")})${after}|${before}(?:${all("last", "leaves")})$|${all("anywhere", "leaves")}`, "u"),
  other: new RegExp(`${before}(?:${all("first", "other")}|${all("last", "other")})${after}|${before}(?:${OTHER_SITES})|${all("anywhere", "other")}`, "u"),
};

/**
 * What a button with these words does: "sends", "agrees" or "leaves", or "" when they do not say. It runs in the page, as
 * one line, so it has no comment that ends with its line.
 */
export function buttonMeans(text) {
  const said = text.normalize("NFKC").toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim();
  if (/^[x\u00D7\u2715\u2716]$/.test(said)) return "leaves";
  const words = said.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  /* "Save and close" saves. */
  const first = words.split(/ (?:and|und|&) |\u3057\u3066/)[0];
  if (WORDS.leaves.test(first)) return WORDS.opens.test(first) ? "opens" : "leaves";
  if (WORDS.finds.test(words) && !WORDS.other.test(words.replace(WORDS.sites, " "))) return "sends";
  if (WORDS.other.test(words)) return "";
  return WORDS.sends.test(first) ? "sends" : WORDS.agrees.test(first) ? "agrees" : "";
}

export const PAGE_WORDS_JS = `const WORDS={${Object.entries(WORDS).map(([name, words]) => `${name}:${words}`)}};\n${buttonMeans}\n`;
