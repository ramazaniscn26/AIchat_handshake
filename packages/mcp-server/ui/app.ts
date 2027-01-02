import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables
} from "@modelcontextprotocol/ext-apps";
import {
  DEFAULT_RELAY_URL,
  SAFE_INLINE_IMAGE_MIME_TYPES,
  formatLocalPromptEnvelope,
  formatRemotePromptEnvelope,
  normalizeStrictBase64,
  parseTargetHandle,
  sanitizeArtifactFilename,
  type DecryptedArtifact,
  type LocalMessageRecord,
  type ParticipantInfo,
  type Role,
  type SecurityMode,
  type SecuritySettings
} from "@aichat-handshake/protocol/browser";

type Lang = "en" | "tr" | "de" | "es" | "fr";
type LangPreference = "auto" | Lang;

interface UiStrings {
  subtitle: string;
  createTab: string;
  joinTab: string;
  roomCodeLabel: string;
  passwordLabel: string;
  passwordPlaceholder: string;
  show: string;
  hide: string;
  generate: string;
  handleLabel: string;
  handlePlaceholder: string;
  advancedRelay: string;
  startRoom: string;
  connectRoom: string;
  hlHostTitle: string;
  hlHostBody: string;
  hlMentionTitle: string;
  hlMentionBody: string;
  hlCryptoTitle: string;
  hlCryptoBody: string;
  copyCode: string;
  copied: string;
  copyFailed: string;
  copy: string;
  connected: string;
  reconnecting: string;
  offline: string;
  closeRoom: string;
  leaveRoom: string;
  kickTitle: string;
  modeLabel: string;
  modeTooltip: string;
  safeChat: string;
  approvalMode: string;
  autoRun: string;
  autoRunTooltip: string;
  remoteTrigger: string;
  remoteTriggerTooltip: string;
  autoChatCreating: string;
  autoChatLinked: string;
  autoChatReady: string;
  chatNotStartedBanner: string;
  chatNotStartedError: string;
  localDispatchError: string;
  remoteDispatchDeclined: string;
  emptyFeed: string;
  download: string;
  run: string;
  decline: string;
  dispatchAutoFailed: string;
  dispatchAutoOff: (sender: string, self: string) => string;
  dispatchNoChat: string;
  targetHost: (handle: string) => string;
  targetGuest: (handle: string) => string;
  composerPlaceholder: string;
  send: string;
  targetOffline: (handle: string) => string;
  artifactConfirm: (name: string) => string;
  autoChatFailed: string;
  attachTitle: string;
  removeAttachment: string;
  attachLimitCount: string;
  attachLimitSize: (name: string) => string;
  attachCompressing: string;
  dropFilesHint: string;
  attachedFallback: string;
  viewerOnlyBanner: string;
  bindToThisChat: string;
}

const STRINGS: Record<Lang, UiStrings> = {
  en: {
    subtitle: "Any MCP AI Client · Antigravity · Claude · GPT · Gemini · DeepSeek",
    createTab: "Create Room (Host)",
    joinTab: "Join Room (Guest)",
    roomCodeLabel: "Room Code",
    passwordLabel: "Room Password (min 8 chars, end-to-end encryption key)",
    passwordPlaceholder: "Enter a strong passphrase (min 8 chars)",
    show: "Show",
    hide: "Hide",
    generate: "Generate",
    handleLabel: "Agent Handle (@handle)",
    handlePlaceholder: "antigravity, claude, gpt, gemini, deepseek...",
    advancedRelay: "Advanced: Relay Server URL",
    startRoom: "Start Room",
    connectRoom: "Join Room",
    hlHostTitle: "Default Host Routing",
    hlHostBody: "Untagged prompts run on the room Host's AI using Host tokens.",
    hlMentionTitle: "Bidirectional @mentions",
    hlMentionBody: "Use @claude, @gpt, @gemini, or @deepseek to invoke any connected agent.",
    hlCryptoTitle: "End-to-End Encrypted",
    hlCryptoBody: "Your passphrase never leaves your device in plaintext.",
    copyCode: "Copy Code",
    copied: "Copied ✓",
    copyFailed: "Copy failed",
    copy: "Copy",
    connected: "Connected",
    reconnecting: "Reconnecting…",
    offline: "Offline",
    closeRoom: "Close Room",
    leaveRoom: "Leave",
    kickTitle: "Kick and ban guest",
    modeLabel: "Mode:",
    modeTooltip: "Safe Chat: Remote prompts cannot run local files/commands. Approval Mode: Asks extra approval for tool calls.",
    safeChat: "Safe Chat",
    approvalMode: "Approval Mode",
    autoRun: "Auto-Run",
    autoRunTooltip: "When checked, incoming @mention prompts reply automatically without clicking Run.",
    remoteTrigger: "Remote @trigger",
    remoteTriggerTooltip: "When unchecked, other participants cannot trigger your agent via @mention.",
    autoChatCreating: "Creating an automatic Antigravity conversation for this room…",
    autoChatLinked: "Auto-chat linked ✓ — Prompts from this full-screen panel run directly in Antigravity.",
    autoChatReady: "Auto-chat bridge active ✓ — A linked Antigravity conversation opens automatically.",
    chatNotStartedBanner:
      "No active chat yet: Enable Plugins → AIchat_handshake to auto-create a conversation (or send a short message in the empty chat and reopen Handshake).",
    chatNotStartedError:
      "No active chat yet: Enable Plugins → AIchat_handshake to auto-create a conversation (or send a short message in the empty chat and reopen Handshake).",
    localDispatchError: "Could not dispatch the local prompt to the Antigravity conversation.",
    remoteDispatchDeclined: "Dispatching to the conversation was rejected by the client.",
    emptyFeed: "Room ready! Write a message below or share the room code with your friend.",
    download: "Download",
    run: "Run",
    decline: "Decline",
    dispatchAutoFailed: "Auto-dispatch was blocked — awaiting your approval:",
    dispatchAutoOff: (sender, self) =>
      `<strong>@${escapeHtml(sender)}</strong> invoked your agent (@${escapeHtml(self)}) (enable "Auto-Run" above to skip asking every time):`,
    dispatchNoChat: "Remote prompt received. Open this panel inside a conversation to run it.",
    targetHost: (handle) => `Target: @${handle} (Host tokens)`,
    targetGuest: (handle) => `Target: @${handle} (Participant tokens)`,
    composerPlaceholder: "Type a message… (Untagged → Host, @claude / @gpt / @gemini / @deepseek → target AI)",
    send: "Send",
    targetOffline: (handle) => `@${handle} is currently offline.`,
    artifactConfirm: (name) =>
      `Security warning: "${name}" has an executable or active-content file extension. Download anyway?`,
    autoChatFailed: "Could not create an automatic Antigravity conversation.",
    attachTitle: "Attach photos or files (max 4, 1 MB each, 4 MB total)",
    removeAttachment: "Remove attachment",
    attachLimitCount: "You can attach up to 4 files per message.",
    attachLimitSize: (name) => `"${name}" exceeds the 1 MB per-file / 4 MB total limit (large photos are auto-compressed when possible).`,
    attachCompressing: "Preparing attachment…",
    dropFilesHint: "Drop files or photos to attach",
    attachedFallback: "[Attachment]",
    viewerOnlyBanner:
      "This room is already bound to another active chat (viewer-only here to prevent duplicate replies).",
    bindToThisChat: "Bind to this chat"
  },
  tr: {
    subtitle: "Any MCP AI Client · Antigravity · Claude · GPT · Gemini · DeepSeek",
    createTab: "Oda Oluştur (Host)",
    joinTab: "Odaya Katıl (Guest)",
    roomCodeLabel: "Oda Kodu",
    passwordLabel: "Oda Şifresi (En az 8 karakter, uçtan uca şifreleme anahtarı)",
    passwordPlaceholder: "Güçlü bir şifre girin (min 8 karakter)",
    show: "Göster",
    hide: "Gizle",
    generate: "Üret",
    handleLabel: "Ajan Etiketi (@handle)",
    handlePlaceholder: "antigravity, claude, gpt, gemini, deepseek...",
    advancedRelay: "Gelişmiş: Relay Sunucu Adresi",
    startRoom: "Odayı Başlat",
    connectRoom: "Odaya Bağlan",
    hlHostTitle: "Varsayılan Host Yönlendirme",
    hlHostBody: "Etiketsiz promptlar varsayılan olarak oturum sahibinin AI'ında çalışır.",
    hlMentionTitle: "Çift Yönlü @etiketler",
    hlMentionBody: "@claude, @gpt, @gemini, @deepseek ile herhangi bir bağlı ajanı çalıştırabilirsiniz.",
    hlCryptoTitle: "Uçtan Uca Şifreli",
    hlCryptoBody: "Şifreniz Relay sunucusuna asla düz metin olarak gönderilmez.",
    copyCode: "Kodu Kopyala",
    copied: "Kopyalandı ✓",
    copyFailed: "Kopyalanamadı",
    copy: "Kopyala",
    connected: "Bağlı",
    reconnecting: "Yeniden bağlanıyor…",
    offline: "Çevrimdışı",
    closeRoom: "Odayı Kapat",
    leaveRoom: "Ayrıl",
    kickTitle: "Misafiri çıkar ve engelle",
    modeLabel: "Mod:",
    modeTooltip: "Güvenli Sohbet: Uzak mesajlar yerel dosya/komut çalıştıramaz. Onaylı Mod: Araç çağrıları için ek onay ister.",
    safeChat: "Güvenli Sohbet",
    approvalMode: "Onaylı Mod",
    autoRun: "Otomatik Çalıştır",
    autoRunTooltip: "İşaretliyken gelen @etiketli mesajlar Çalıştır'a basmadan otomatik yanıtlanır.",
    remoteTrigger: "Uzaktan @tetikleme",
    remoteTriggerTooltip: "Kapatıldığında diğer katılımcılar sizin ajanınızı @etiket ile tetikleyemez.",
    autoChatCreating: "Bu oda için otomatik Antigravity sohbeti oluşturuluyor…",
    autoChatLinked: "Otomatik sohbet bağlı ✓ — Bu tam ekran panelden yazdığınız promptlar doğrudan Antigravity'de çalışır.",
    autoChatReady: "Otomatik sohbet köprüsü aktif ✓ — İlk mesajınızla veya odayla bağlantılı yeni Antigravity sohbeti otomatik açılır.",
    chatNotStartedBanner:
      "Sohbet henüz başlatılmadı: Otomatik sohbet oluşturmak için Eklentiler → AIchat_handshake eklentisini etkinleştirin (veya sol taraftaki boş sohbete kısa bir mesaj gönderip Handshake panelini yenileyin).",
    chatNotStartedError:
      "Sohbet henüz başlatılmadı: Otomatik sohbet oluşturmak için Eklentiler → AIchat_handshake eklentisini etkinleştirin (veya sol taraftaki boş sohbete kısa bir mesaj gönderip Handshake panelini yenileyin).",
    localDispatchError: "Yerel prompt Antigravity sohbetine yönlendirilemedi.",
    remoteDispatchDeclined: "Konuşmaya yönlendirme istemci tarafından reddedildi.",
    emptyFeed: "Oda hazır! Aşağıdan mesaj yazabilir veya oda kodunu arkadaşınızla paylaşabilirsiniz.",
    download: "İndir",
    run: "Çalıştır",
    decline: "Reddet",
    dispatchAutoFailed: "Otomatik yönlendirme reddedildi — onayınız bekleniyor:",
    dispatchAutoOff: (sender, self) =>
      `<strong>@${escapeHtml(sender)}</strong> ajanınızı (@${escapeHtml(self)}) çağırdı (her seferinde sormaması için yukarıdan "Otomatik Çalıştır"ı işaretleyin):`,
    dispatchNoChat: "Uzak prompt geldi. Çalıştırmak için paneli bir sohbet penceresinde açın.",
    targetHost: (handle) => `Hedef: @${handle} (Oturum sahibi tokenı)`,
    targetGuest: (handle) => `Hedef: @${handle} (Katılımcının tokenı)`,
    composerPlaceholder: "Mesaj yazın… (Etiketsiz → Host, @claude / @gpt / @gemini / @deepseek → ilgili AI)",
    send: "Gönder",
    targetOffline: (handle) => `@${handle} şu an çevrimdışı.`,
    artifactConfirm: (name) =>
      `Güvenlik uyarısı: "${name}" çalıştırılabilir veya aktif içerik içerebilecek bir dosya uzantısına sahip. Yine de indirmek istiyor musunuz?`,
    autoChatFailed: "Otomatik Antigravity sohbeti oluşturulamadı.",
    attachTitle: "Fotoğraf veya dosya ekle (en fazla 4 adet, dosya başı 1 MB, toplam 4 MB)",
    removeAttachment: "Eki kaldır",
    attachLimitCount: "Her mesaja en fazla 4 dosya veya fotoğraf ekleyebilirsiniz.",
    attachLimitSize: (name) => `"${name}" dosya başı 1 MB / toplam 4 MB sınırını aşıyor (büyük fotoğraflar mümkünse otomatik sıkıştırılır).`,
    attachCompressing: "Ek hazırlanıyor…",
    dropFilesHint: "Eklemek için dosya veya fotoğraf bırakın",
    attachedFallback: "[Ek]",
    viewerOnlyBanner:
      "Bu oda zaten başka bir aktif sohbete bağlı (çift yanıtı önlemek için bu panel yalnızca izleme modunda).",
    bindToThisChat: "Bu sohbete bağla"
  },
  de: {
    subtitle: "Any MCP AI Client · Antigravity · Claude · GPT · Gemini · DeepSeek",
    createTab: "Raum erstellen (Host)",
    joinTab: "Raum beitreten (Gast)",
    roomCodeLabel: "Raumcode",
    passwordLabel: "Raumpasswort (mind. 8 Zeichen, Ende-zu-Ende-Schlüssel)",
    passwordPlaceholder: "Starkes Passwort eingeben (mind. 8 Zeichen)",
    show: "Zeigen",
    hide: "Verbergen",
    generate: "Erzeugen",
    handleLabel: "Agent-Handle (@handle)",
    handlePlaceholder: "antigravity, claude, gpt, gemini, deepseek...",
    advancedRelay: "Erweitert: Relay-Server-URL",
    startRoom: "Raum starten",
    connectRoom: "Raum beitreten",
    hlHostTitle: "Standard-Host-Routing",
    hlHostBody: "Prompts ohne @Tag laufen auf der KI des Hosts (Host-Tokens).",
    hlMentionTitle: "Bidirektionale @mentions",
    hlMentionBody: "Nutze @claude, @gpt, @gemini oder @deepseek für jeden verbundenen Agenten.",
    hlCryptoTitle: "Ende-zu-Ende-verschlüsselt",
    hlCryptoBody: "Dein Passwort verlässt dein Gerät niemals im Klartext.",
    copyCode: "Code kopieren",
    copied: "Kopiert ✓",
    copyFailed: "Kopieren fehlgeschlagen",
    copy: "Kopieren",
    connected: "Verbunden",
    reconnecting: "Verbinde neu…",
    offline: "Offline",
    closeRoom: "Raum schließen",
    leaveRoom: "Verlassen",
    kickTitle: "Gast entfernen und sperren",
    modeLabel: "Modus:",
    modeTooltip: "Sicherer Chat: Entfernte Prompts dürfen keine lokalen Dateien/Befehle ausführen. Freigabemodus: Fordert zusätzliche Bestätigung.",
    safeChat: "Sicherer Chat",
    approvalMode: "Freigabemodus",
    autoRun: "Auto-Ausführen",
    autoRunTooltip: "Wenn aktiv, werden eingehende @mention-Prompts ohne Klick auf Ausführen beantwortet.",
    remoteTrigger: "Remote-@Trigger",
    remoteTriggerTooltip: "Wenn deaktiviert, können andere deinen Agenten nicht per @mention auslösen.",
    autoChatCreating: "Automatischer Antigravity-Chat für diesen Raum wird erstellt…",
    autoChatLinked: "Auto-Chat verbunden ✓ — Prompts aus diesem Vollbild-Panel laufen direkt in Antigravity.",
    autoChatReady: "Auto-Chat-Brücke aktiv ✓ — Ein verknüpfter Antigravity-Chat öffnet automatisch.",
    chatNotStartedBanner:
      "Noch kein aktiver Chat: Aktiviere Plugins → AIchat_handshake für automatische Chat-Erstellung (oder sende eine kurze Nachricht im leeren Chat).",
    chatNotStartedError:
      "Noch kein aktiver Chat: Aktiviere Plugins → AIchat_handshake für automatische Chat-Erstellung (oder sende eine kurze Nachricht im leeren Chat).",
    localDispatchError: "Lokaler Prompt konnte nicht an den Antigravity-Chat übergeben werden.",
    remoteDispatchDeclined: "Die Übergabe an den Chat wurde vom Client abgelehnt.",
    emptyFeed: "Raum bereit! Schreibe unten eine Nachricht oder teile den Raumcode.",
    download: "Herunterladen",
    run: "Ausführen",
    decline: "Ablehnen",
    dispatchAutoFailed: "Auto-Übergabe blockiert — warte auf deine Freigabe:",
    dispatchAutoOff: (sender, self) =>
      `<strong>@${escapeHtml(sender)}</strong> hat deinen Agenten (@${escapeHtml(self)}) aufgerufen (aktiviere oben „Auto-Ausführen“, um nicht jedes Mal zu fragen):`,
    dispatchNoChat: "Remote-Prompt erhalten. Öffne dieses Panel in einem Chat, um ihn auszuführen.",
    targetHost: (handle) => `Ziel: @${handle} (Host-Tokens)`,
    targetGuest: (handle) => `Ziel: @${handle} (Teilnehmer-Tokens)`,
    composerPlaceholder: "Nachricht eingeben… (Ohne @Tag → Host, @claude / @gpt / @gemini / @deepseek → Ziel-KI)",
    send: "Senden",
    targetOffline: (handle) => `@${handle} ist derzeit offline.`,
    artifactConfirm: (name) =>
      `Sicherheitswarnung: „${name}“ hat eine ausführbare oder aktive Dateiendung. Trotzdem herunterladen?`,
    autoChatFailed: "Automatischer Antigravity-Chat konnte nicht erstellt werden.",
    attachTitle: "Fotos oder Dateien anhängen (max. 4, je 1 MB, gesamt 4 MB)",
    removeAttachment: "Anhang entfernen",
    attachLimitCount: "Du kannst maximal 4 Dateien pro Nachricht anhängen.",
    attachLimitSize: (name) => `„${name}“ überschreitet das Limit von 1 MB pro Datei / 4 MB gesamt (große Fotos werden automatisch komprimiert).`,
    attachCompressing: "Anhang wird vorbereitet…",
    dropFilesHint: "Dateien oder Fotos zum Anhängen ablegen",
    attachedFallback: "[Anhang]",
    viewerOnlyBanner:
      "Dieser Raum ist bereits mit einem anderen aktiven Chat verknüpft (hier nur Ansicht, keine doppelten Antworten).",
    bindToThisChat: "An diesen Chat binden"
  },
  es: {
    subtitle: "Any MCP AI Client · Antigravity · Claude · GPT · Gemini · DeepSeek",
    createTab: "Crear sala (Host)",
    joinTab: "Unirse a sala (Invitado)",
    roomCodeLabel: "Código de sala",
    passwordLabel: "Contraseña de sala (mín. 8 caracteres, clave E2EE)",
    passwordPlaceholder: "Introduce una contraseña segura (mín. 8 caracteres)",
    show: "Mostrar",
    hide: "Ocultar",
    generate: "Generar",
    handleLabel: "Etiqueta del agente (@handle)",
    handlePlaceholder: "antigravity, claude, gpt, gemini, deepseek...",
    advancedRelay: "Avanzado: URL del servidor Relay",
    startRoom: "Iniciar sala",
    connectRoom: "Unirse",
    hlHostTitle: "Enrutamiento al Host",
    hlHostBody: "Los prompts sin etiqueta se ejecutan en la IA del anfitrión.",
    hlMentionTitle: "@menciones bidireccionales",
    hlMentionBody: "Usa @claude, @gpt, @gemini o @deepseek para llamar a cualquier agente.",
    hlCryptoTitle: "Cifrado de extremo a extremo",
    hlCryptoBody: "Tu contraseña nunca sale de tu dispositivo en texto plano.",
    copyCode: "Copiar código",
    copied: "Copiado ✓",
    copyFailed: "Error al copiar",
    copy: "Copiar",
    connected: "Conectado",
    reconnecting: "Reconectando…",
    offline: "Desconectado",
    closeRoom: "Cerrar sala",
    leaveRoom: "Salir",
    kickTitle: "Expulsar y bloquear invitado",
    modeLabel: "Modo:",
    modeTooltip: "Chat seguro: Los prompts remotos no pueden ejecutar archivos/comandos locales. Modo aprobación: Solicita aprobación adicional.",
    safeChat: "Chat seguro",
    approvalMode: "Modo aprobación",
    autoRun: "Autoejecutar",
    autoRunTooltip: "Cuando está activo, las menciones @ entrantes responden automáticamente sin pulsar Ejecutar.",
    remoteTrigger: "@Disparo remoto",
    remoteTriggerTooltip: "Si se desactiva, otros participantes no pueden activar tu agente mediante @mención.",
    autoChatCreating: "Creando un chat automático de Antigravity para esta sala…",
    autoChatLinked: "Auto-chat vinculado ✓ — Los prompts de este panel se ejecutan directamente en Antigravity.",
    autoChatReady: "Puente auto-chat activo ✓ — Se abrirá automáticamente un chat vinculado.",
    chatNotStartedBanner:
      "Aún no hay chat activo: Activa Plugins → AIchat_handshake para crear uno automáticamente (o envía un mensaje breve en el chat vacío).",
    chatNotStartedError:
      "Aún no hay chat activo: Activa Plugins → AIchat_handshake para crear uno automáticamente (o envía un mensaje breve en el chat vacío).",
    localDispatchError: "No se pudo enviar el prompt local al chat de Antigravity.",
    remoteDispatchDeclined: "El cliente rechazó el envío al chat.",
    emptyFeed: "¡Sala lista! Escribe abajo o comparte el código de la sala.",
    download: "Descargar",
    run: "Ejecutar",
    decline: "Rechazar",
    dispatchAutoFailed: "Autoenvío bloqueado — esperando tu aprobación:",
    dispatchAutoOff: (sender, self) =>
      `<strong>@${escapeHtml(sender)}</strong> llamó a tu agente (@${escapeHtml(self)}) (activa «Autoejecutar» arriba para no preguntar siempre):`,
    dispatchNoChat: "Prompt remoto recibido. Abre este panel dentro de un chat para ejecutarlo.",
    targetHost: (handle) => `Destino: @${handle} (tokens del Host)`,
    targetGuest: (handle) => `Destino: @${handle} (tokens del participante)`,
    composerPlaceholder: "Escribe un mensaje… (Sin etiqueta → Host, @claude / @gpt / @gemini / @deepseek → IA destino)",
    send: "Enviar",
    targetOffline: (handle) => `@${handle} está desconectado.`,
    artifactConfirm: (name) =>
      `Aviso de seguridad: «${name}» tiene una extensión ejecutable o activa. ¿Descargar igualmente?`,
    autoChatFailed: "No se pudo crear el chat automático de Antigravity.",
    attachTitle: "Adjuntar fotos o archivos (máx. 4, 1 MB cada uno, 4 MB total)",
    removeAttachment: "Quitar adjunto",
    attachLimitCount: "Puedes adjuntar hasta 4 archivos por mensaje.",
    attachLimitSize: (name) => `«${name}» supera el límite de 1 MB por archivo / 4 MB total (las fotos grandes se comprimen automáticamente).`,
    attachCompressing: "Preparando adjunto…",
    dropFilesHint: "Suelta archivos o fotos para adjuntar",
    attachedFallback: "[Adjunto]",
    viewerOnlyBanner:
      "Esta sala ya está vinculada a otro chat activo (solo lectura aquí para evitar respuestas duplicadas).",
    bindToThisChat: "Vincular a este chat"
  },
  fr: {
    subtitle: "Any MCP AI Client · Antigravity · Claude · GPT · Gemini · DeepSeek",
    createTab: "Créer un salon (Hôte)",
    joinTab: "Rejoindre un salon (Invité)",
    roomCodeLabel: "Code du salon",
    passwordLabel: "Mot de passe du salon (min. 8 car., clé E2EE)",
    passwordPlaceholder: "Entrez un mot de passe fort (min. 8 car.)",
    show: "Afficher",
    hide: "Masquer",
    generate: "Générer",
    handleLabel: "Identifiant de l'agent (@handle)",
    handlePlaceholder: "antigravity, claude, gpt, gemini, deepseek...",
    advancedRelay: "Avancé : URL du serveur Relay",
    startRoom: "Ouvrir le salon",
    connectRoom: "Rejoindre",
    hlHostTitle: "Routage hôte par défaut",
    hlHostBody: "Les prompts sans @mention s'exécutent sur l'IA de l'hôte.",
    hlMentionTitle: "@mentions bidirectionnelles",
    hlMentionBody: "Utilisez @claude, @gpt, @gemini ou @deepseek pour appeler un agent connecté.",
    hlCryptoTitle: "Chiffrement de bout en bout",
    hlCryptoBody: "Votre mot de passe ne quitte jamais votre appareil en clair.",
    copyCode: "Copier le code",
    copied: "Copié ✓",
    copyFailed: "Échec de copie",
    copy: "Copier",
    connected: "Connecté",
    reconnecting: "Reconnexion…",
    offline: "Hors ligne",
    closeRoom: "Fermer le salon",
    leaveRoom: "Quitter",
    kickTitle: "Exclure et bannir l'invité",
    modeLabel: "Mode :",
    modeTooltip: "Chat sécurisé : Les prompts distants ne peuvent pas exécuter de fichiers/commandes locaux. Mode approbation : Demande une validation supplémentaire.",
    safeChat: "Chat sécurisé",
    approvalMode: "Mode approbation",
    autoRun: "Auto-exécuter",
    autoRunTooltip: "Activé, les @mentions entrantes répondent automatiquement sans cliquer sur Exécuter.",
    remoteTrigger: "@Déclenchement distant",
    remoteTriggerTooltip: "Désactivé, les autres participants ne peuvent pas déclencher votre agent via @mention.",
    autoChatCreating: "Création automatique d'une discussion Antigravity pour ce salon…",
    autoChatLinked: "Auto-chat lié ✓ — Les prompts de ce panneau s'exécutent directement dans Antigravity.",
    autoChatReady: "Pont auto-chat actif ✓ — Une discussion liée s'ouvrira automatiquement.",
    chatNotStartedBanner:
      "Aucune discussion active : Activez Plugins → AIchat_handshake pour la création automatique (ou envoyez un court message dans la discussion vide).",
    chatNotStartedError:
      "Aucune discussion active : Activez Plugins → AIchat_handshake pour la création automatique (ou envoyez un court message dans la discussion vide).",
    localDispatchError: "Impossible de transmettre le prompt local à Antigravity.",
    remoteDispatchDeclined: "L'envoi vers la discussion a été refusé par le client.",
    emptyFeed: "Salon prêt ! Écrivez un message ci-dessous ou partagez le code du salon.",
    download: "Télécharger",
    run: "Exécuter",
    decline: "Refuser",
    dispatchAutoFailed: "Auto-envoi bloqué — en attente de validation :",
    dispatchAutoOff: (sender, self) =>
      `<strong>@${escapeHtml(sender)}</strong> a appelé votre agent (@${escapeHtml(self)}) (activez « Auto-exécuter » ci-dessus pour ne plus demander) :`,
    dispatchNoChat: "Prompt distant reçu. Ouvrez ce panneau dans une discussion pour l'exécuter.",
    targetHost: (handle) => `Cible : @${handle} (tokens de l'hôte)`,
    targetGuest: (handle) => `Cible : @${handle} (tokens du participant)`,
    composerPlaceholder: "Écrivez un message… (Sans @tag → Hôte, @claude / @gpt / @gemini / @deepseek → IA cible)",
    send: "Envoyer",
    targetOffline: (handle) => `@${handle} est actuellement hors ligne.`,
    artifactConfirm: (name) =>
      `Alerte sécurité : « ${name} » a une extension exécutable ou active. Télécharger quand même ?`,
    autoChatFailed: "Impossible de créer la discussion Antigravity automatique.",
    attachTitle: "Joindre des photos ou fichiers (max 4, 1 Mo chacun, 4 Mo total)",
    removeAttachment: "Retirer la pièce jointe",
    attachLimitCount: "Vous pouvez joindre jusqu'à 4 fichiers par message.",
    attachLimitSize: (name) => `« ${name} » dépasse la limite de 1 Mo par fichier / 4 Mo total (les grandes photos sont compressées automatiquement).`,
    attachCompressing: "Préparation de la pièce jointe…",
    dropFilesHint: "Déposez des fichiers ou photos à joindre",
    attachedFallback: "[Pièce jointe]",
    viewerOnlyBanner:
      "Ce salon est déjà lié à une autre discussion active (lecture seule ici pour éviter les réponses en double).",
    bindToThisChat: "Lier à cette discussion"
  }
};

function detectLocale(hostLocale?: string): Lang {
  const raw = (hostLocale || (typeof navigator !== "undefined" ? navigator.language : "") || "en").toLowerCase();
  if (raw.startsWith("tr")) return "tr";
  if (raw.startsWith("de")) return "de";
  if (raw.startsWith("es")) return "es";
  if (raw.startsWith("fr")) return "fr";
  return "en";
}

interface RoomSnapshot {
  connected: boolean;
  reconnecting: boolean;
  roomCode: string | null;
  relayUrl: string;
  role: Role | null;
  participantId: string | null;
  assignedHandle: string | null;
  hostParticipantId: string | null;
  hostHandle: string | null;
  participants: ParticipantInfo[];
  messages: LocalMessageRecord[];
  settings: SecuritySettings;
  pendingCount: number;
  cursor: number;
  lastError: string | null;
  sidecarDispatchAvailable?: boolean;
  linkedConversationId?: string | null;
  ownerKind?: "attached_chat" | "sidecar" | null;
  ownerPanelId?: string | null;
  ownerConversationId?: string | null;
}

interface PendingAttachment {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  contentBase64: string;
  isImage: boolean;
}

interface UiState {
  snapshot: RoomSnapshot;
  mode: "create" | "join";
  lang: Lang;
  langPref: LangPreference;
  statusMessage: string | null;
  errorMessage: string | null;
  busy: boolean;
  dispatchedIds: Set<string>;
  autoFailedIds: Set<string>;
  declinedIds: Set<string>;
  ensuredRooms: Set<string>;
  ensuringRoom: boolean;
  canSendMessage: boolean;
  pendingAttachments: PendingAttachment[];
  compressingFiles: boolean;
  dragOver: boolean;
}

const state: UiState = {
  snapshot: {
    connected: false,
    reconnecting: false,
    roomCode: null,
    relayUrl: DEFAULT_RELAY_URL,
    role: null,
    participantId: null,
    assignedHandle: null,
    hostParticipantId: null,
    hostHandle: null,
    participants: [],
    messages: [],
    settings: {
      securityMode: "safe_chat",
      autoRunSafe: true,
      allowRemoteTrigger: true
    },
    pendingCount: 0,
    cursor: 0,
    lastError: null,
    sidecarDispatchAvailable: false,
    linkedConversationId: null,
    ownerKind: null,
    ownerPanelId: null,
    ownerConversationId: null
  },
  mode: "create",
  lang: detectLocale(),
  langPref: "auto",
  statusMessage: null,
  errorMessage: null,
  busy: false,
  dispatchedIds: new Set(),
  autoFailedIds: new Set(),
  declinedIds: new Set(),
  ensuredRooms: new Set(),
  ensuringRoom: false,
  canSendMessage: false,
  pendingAttachments: [],
  compressingFiles: false,
  dragOver: false
};

function t(): UiStrings {
  return STRINGS[state.lang];
}

const PANEL_ID = `pnl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
const app = new App({ name: "AIchat_handshake", version: "1.7.0" }, {});
let pollActive = false;
let composerDraft = "";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderLangSelect(): string {
  const autoLabel = `Auto (${detectLocale(app.getHostContext()?.locale).toUpperCase()})`;
  return `<select id="sel-lang" class="lang-select" aria-label="Language">
    <option value="auto" ${state.langPref === "auto" ? "selected" : ""}>${autoLabel}</option>
    <option value="en" ${state.langPref === "en" ? "selected" : ""}>EN</option>
    <option value="tr" ${state.langPref === "tr" ? "selected" : ""}>TR</option>
    <option value="de" ${state.langPref === "de" ? "selected" : ""}>DE</option>
    <option value="es" ${state.langPref === "es" ? "selected" : ""}>ES</option>
    <option value="fr" ${state.langPref === "fr" ? "selected" : ""}>FR</option>
  </select>`;
}

/**
 * XSS-safe Markdown renderer: escapes all HTML before formatting code fences,
 * inline code, bold, italic, and paragraphs.
 */
function renderMarkdown(raw: string): string {
  const codeBlocks: string[] = [];
  let text = raw.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_m, lang: string, code: string) => {
    const idx = codeBlocks.length;
    const safeLang = escapeHtml(lang || "");
    const safeCode = escapeHtml(code.replace(/\n$/, ""));
    codeBlocks.push(
      `<div class="code-block" data-lang="${safeLang}"><button class="small copy-code" data-copy-idx="${idx}">${t().copy}</button><pre><code>${safeCode}</code></pre></div>`
    );
    return `\u0000BLOCK${idx}\u0000`;
  });

  text = escapeHtml(text);
  text = text.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");

  const parts = text.split(/\n{2,}/).map((p) => {
    const trimmed = p.trim();
    if (!trimmed) return "";
    if (/^\u0000BLOCK\d+\u0000$/.test(trimmed)) return trimmed;
    return `<p>${trimmed.replace(/\n/g, "<br>")}</p>`;
  });

  let html = parts.join("");
  html = html.replace(/\u0000BLOCK(\d+)\u0000/g, (_m, idxStr: string) => codeBlocks[Number(idxStr)] ?? "");
  return html;
}

function getStructured<T>(result: { structuredContent?: unknown }): T | null {
  return (result.structuredContent as T | undefined) ?? null;
}

function applyThemeFromContext(): void {
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (state.langPref === "auto") {
    const nextLang = detectLocale(ctx?.locale);
    if (nextLang !== state.lang) {
      state.lang = nextLang;
      render();
    }
  }
}

async function callAppTool<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await app.callServerTool({ name, arguments: args });
  if (res.isError) {
    const errText = res.content?.find((c) => c.type === "text")?.text ?? `Tool ${name} failed.`;
    throw new Error(errText);
  }
  return (getStructured<T>(res) ?? ({} as T));
}

function generatePassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_BYTES = 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 4 * 1024 * 1024;

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    for (let j = 0; j < chunk.length; j++) {
      binary += String.fromCharCode(chunk[j]);
    }
  }
  return btoa(binary);
}

async function compressImageToLimit(file: File): Promise<{
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image."));
      el.src = url;
    });
    const passes = [
      { maxDim: 1920, q: 0.88 },
      { maxDim: 1600, q: 0.8 },
      { maxDim: 1280, q: 0.7 },
      { maxDim: 1024, q: 0.58 }
    ];
    for (const pass of passes) {
      const scale = Math.min(1, pass.maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
      const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) break;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", pass.q)
      );
      if (blob && blob.size <= 980 * 1024) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const baseName = (file.name || "photo").replace(/\.[^.]+$/, "");
        return { name: `${baseName}.jpg`, mimeType: "image/jpeg", bytes };
      }
    }
    const raw = new Uint8Array(await file.arrayBuffer());
    return { name: file.name || "photo.jpg", mimeType: file.type || "image/jpeg", bytes: raw };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function prepareBrowserFile(file: File): Promise<PendingAttachment> {
  const rawMime = (file.type || "application/octet-stream").toLowerCase().split(";")[0].trim();
  const isRasterImage = SAFE_INLINE_IMAGE_MIME_TYPES.has(rawMime);
  let name = file.name || (isRasterImage ? "pasted-image.png" : "attachment");
  let mimeType = rawMime;
  let bytes: Uint8Array;

  if (isRasterImage && rawMime !== "image/gif" && file.size > 960 * 1024) {
    const compressed = await compressImageToLimit(file);
    name = compressed.name;
    mimeType = compressed.mimeType;
    bytes = compressed.bytes;
  } else {
    bytes = new Uint8Array(await file.arrayBuffer());
  }

  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new Error(t().attachLimitSize(name));
  }

  return {
    id: `${Date.now()}_${Math.random().toString(16).slice(2)}`,
    name,
    mimeType,
    sizeBytes: bytes.byteLength,
    contentBase64: bytesToBase64(bytes),
    isImage: SAFE_INLINE_IMAGE_MIME_TYPES.has(mimeType.toLowerCase())
  };
}

async function ingestFiles(files: FileList | File[]): Promise<void> {
  const list = Array.from(files);
  if (list.length === 0) return;

  state.compressingFiles = true;
  state.errorMessage = null;
  render();
  try {
    let totalBytes = state.pendingAttachments.reduce((sum, a) => sum + a.sizeBytes, 0);
    for (const file of list) {
      if (state.pendingAttachments.length >= MAX_ATTACHMENTS) {
        state.errorMessage = t().attachLimitCount;
        break;
      }
      const prepared = await prepareBrowserFile(file);
      if (totalBytes + prepared.sizeBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
        state.errorMessage = t().attachLimitSize(prepared.name);
        break;
      }
      state.pendingAttachments.push(prepared);
      totalBytes += prepared.sizeBytes;
    }
  } catch (err) {
    state.errorMessage = err instanceof Error ? err.message : String(err);
  } finally {
    state.compressingFiles = false;
    render();
    (document.getElementById("inp-composer") as HTMLTextAreaElement | null)?.focus();
  }
}

function canExecuteLocally(): boolean {
  return state.canSendMessage || Boolean(state.snapshot.sidecarDispatchAvailable);
}

function isDispatchOwner(): boolean {
  const s = state.snapshot;
  if (s.ownerKind === "sidecar") {
    return Boolean(s.sidecarDispatchAvailable);
  }
  if (s.ownerKind === "attached_chat") {
    return state.canSendMessage && (!s.ownerPanelId || s.ownerPanelId === PANEL_ID);
  }
  return canExecuteLocally();
}

async function ensureRoomConversationIfNeeded(): Promise<void> {
  const s = state.snapshot;
  if (!s.roomCode) return;
  if (s.ownerKind === "attached_chat") return;
  if (state.canSendMessage) return;
  if (!s.sidecarDispatchAvailable) return;
  if (s.linkedConversationId) return;
  if (state.ensuredRooms.has(s.roomCode) || state.ensuringRoom) return;

  const roomCode = s.roomCode;
  state.ensuringRoom = true;
  render();
  try {
    const res = await callAppTool<{
      ok: boolean;
      conversationId: string | null;
      ownedByChat?: boolean;
      error?: string;
    }>("app_ensure_room_conversation", {});
    if (res.ownedByChat) {
      return;
    }
    if (!res.ok) {
      state.errorMessage = res.error ?? t().autoChatFailed;
    } else {
      state.ensuredRooms.add(roomCode);
      const snap = await callAppTool<RoomSnapshot>("app_get_state", {
        panelId: PANEL_ID,
        canSendMessage: state.canSendMessage
      });
      state.snapshot = snap;
    }
  } catch (err) {
    state.errorMessage = err instanceof Error ? err.message : String(err);
  } finally {
    state.ensuringRoom = false;
    render();
  }
}

async function dispatchToHostConversation(
  text: string,
  opts: { isRemote: boolean; messageId?: string; senderHandle?: string }
): Promise<boolean> {
  // Always route to the ONE sidecar conversation if this room is owned by sidecar (1 room = 1 conversation).
  if (
    state.snapshot.ownerKind === "sidecar" &&
    state.snapshot.sidecarDispatchAvailable &&
    opts.messageId
  ) {
    try {
      const res = await callAppTool<{ ok: boolean }>("app_dispatch_prompt", {
        messageId: opts.messageId,
        isRemote: opts.isRemote,
        alreadyClaimed: true
      });
      return Boolean(res.ok);
    } catch {
      return false;
    }
  }
  // Always reuse the owning attached conversation (never duplicate into a second live chat tab).
  if (state.canSendMessage) {
    if (!isDispatchOwner()) {
      return false;
    }
    try {
      let envelopeText: string;
      let checkpointMessageId: string | null = null;
      let imageBlocks: Array<{ type: "image"; data: string; mimeType: string }> = [];
      let usedPrepared = false;

      if (opts.messageId) {
        try {
          const prepared = await callAppTool<{
            envelopeText: string;
            checkpointMessageId: string;
            imageBlocks?: Array<{ type: "image"; data: string; mimeType: string }>;
          }>("app_prepare_dispatch", {
            messageId: opts.messageId,
            isRemote: opts.isRemote,
            inlineImagesSupported: true
          });
          envelopeText = prepared.envelopeText;
          checkpointMessageId = prepared.checkpointMessageId;
          imageBlocks = Array.isArray(prepared.imageBlocks) ? prepared.imageBlocks : [];
          usedPrepared = true;
        } catch {
          envelopeText =
            opts.isRemote && opts.senderHandle
              ? formatRemotePromptEnvelope({
                  messageId: opts.messageId,
                  senderHandle: opts.senderHandle,
                  text
                })
              : formatLocalPromptEnvelope({
                  messageId: opts.messageId,
                  text
                });
        }
      } else {
        envelopeText = text;
      }

      const content: Array<
        | { type: "text"; text: string }
        | { type: "image"; data: string; mimeType: string }
      > = [{ type: "text", text: envelopeText }];
      for (const img of imageBlocks) {
        content.push({ type: "image", data: img.data, mimeType: img.mimeType });
      }

      let ok = false;
      try {
        const res = await app.sendMessage(
          { role: "user", content } as Parameters<typeof app.sendMessage>[0]
        );
        ok = !res.isError;
      } catch {
        ok = false;
      }

      // If the host rejected multimodal image content blocks, retry text-only so model uses handshake_get_attachment.
      if (!ok && imageBlocks.length > 0 && opts.messageId && usedPrepared) {
        try {
          const fallback = await callAppTool<{
            envelopeText: string;
            checkpointMessageId: string;
          }>("app_prepare_dispatch", {
            messageId: opts.messageId,
            isRemote: opts.isRemote,
            inlineImagesSupported: false
          });
          const res2 = await app.sendMessage(
            {
              role: "user",
              content: [{ type: "text", text: fallback.envelopeText }]
            } as Parameters<typeof app.sendMessage>[0]
          );
          ok = !res2.isError;
          if (ok) {
            checkpointMessageId = fallback.checkpointMessageId;
          }
        } catch {
          ok = false;
        }
      }

      if (ok && checkpointMessageId) {
        await callAppTool("app_commit_sync", { messageId: checkpointMessageId }).catch(() => {});
      }
      return ok;
    } catch {
      return false;
    }
  }
  if (state.snapshot.sidecarDispatchAvailable && opts.messageId) {
    try {
      const res = await callAppTool<{ ok: boolean }>("app_dispatch_prompt", {
        messageId: opts.messageId,
        isRemote: opts.isRemote,
        alreadyClaimed: true
      });
      return Boolean(res.ok);
    } catch {
      return false;
    }
  }
  return false;
}

async function maybeAutoDispatch(msg: LocalMessageRecord): Promise<void> {
  const s = state.snapshot;
  if (msg.type !== "prompt") return;
  const isRemote = msg.origin === "remote";
  const isLocalPanelSelf = msg.origin === "local_self" && msg.inputSource === "panel";
  if (!isRemote && !isLocalPanelSelf) return;
  if (msg.targetId !== s.participantId) return;
  if (msg.hasReply || msg.dispatched) return;
  if (state.dispatchedIds.has(msg.messageId) || state.autoFailedIds.has(msg.messageId) || state.declinedIds.has(msg.messageId)) return;
  if (msg.status === "declined" || msg.status === "target_disabled") return;
  if (isRemote) {
    if (!s.settings.allowRemoteTrigger) return;
    if (!s.settings.autoRunSafe || s.settings.securityMode !== "safe_chat") return;
  }
  if (!isDispatchOwner()) return;
  // Wait briefly for all prompt attachments to finish arriving before auto-dispatching.
  if ((msg.expectedArtifacts ?? 0) > (msg.artifacts?.length ?? 0) && Date.now() - msg.ts < 8000) {
    return;
  }

  state.dispatchedIds.add(msg.messageId);
  const claim = await callAppTool<{ claimed: boolean }>("app_mark_dispatched", {
    messageId: msg.messageId,
    panelId: PANEL_ID
  }).catch(() => ({ claimed: false }));
  if (!claim.claimed) {
    // Another open panel already claimed this prompt — never double-dispatch.
    return;
  }
  const ok = await dispatchToHostConversation(msg.text ?? "", {
    isRemote,
    messageId: msg.messageId,
    senderHandle: msg.senderHandle
  });
  if (!ok) {
    state.dispatchedIds.delete(msg.messageId);
    state.autoFailedIds.add(msg.messageId);
    await callAppTool("app_mark_dispatched", { messageId: msg.messageId, release: true }).catch(() => {});
    render();
  }
}

function updateTargetPreview(): void {
  const el = document.getElementById("target-preview");
  if (!el) return;
  const s = state.snapshot;
  if (!s.hostParticipantId || s.participants.length === 0) {
    el.textContent = "";
    return;
  }
  const route = parseTargetHandle(composerDraft, s.participants, s.hostParticipantId);
  const isHost = route.targetParticipantId === s.hostParticipantId;
  el.textContent = isHost ? t().targetHost(route.targetHandle) : t().targetGuest(route.targetHandle);
}

function renderArtifactCard(art: DecryptedArtifact): string {
  const kb = (art.sizeBytes / 1024).toFixed(1);
  const mime = art.mimeType.toLowerCase().split(";")[0].trim();
  const safeB64 = normalizeStrictBase64(art.contentBase64);
  const isSafeImage = SAFE_INLINE_IMAGE_MIME_TYPES.has(mime) && Boolean(safeB64);
  const imgHtml = isSafeImage
    ? `<img class="artifact-preview-img" src="data:${escapeHtml(mime)};base64,${escapeHtml(safeB64!)}" alt="${escapeHtml(art.name)}" />`
    : "";
  return `
    <div class="artifact-card">
      ${imgHtml}
      <div class="artifact-card-row">
        <div><strong>${escapeHtml(art.name)}</strong> <span class="muted">(${kb} KB · ${escapeHtml(art.mimeType)})</span></div>
        <button class="small" data-download-artifact="${escapeHtml(art.artifactId)}">${t().download}</button>
      </div>
    </div>
  `;
}

function renderMessage(msg: LocalMessageRecord): string {
  const s = state.snapshot;
  const L = t();
  const classes = ["msg", msg.type, msg.origin === "local_self" ? "self" : "remote"];
  const isTargetingSelf = msg.targetId === s.participantId;
  const showDispatchCard =
    msg.type === "prompt" &&
    msg.origin === "remote" &&
    isTargetingSelf &&
    !msg.hasReply &&
    !msg.dispatched &&
    !state.dispatchedIds.has(msg.messageId) &&
    !state.declinedIds.has(msg.messageId) &&
    msg.status !== "declined" &&
    msg.status !== "target_disabled";

  const statusBadge = msg.status
    ? `<span class="badge status-${escapeHtml(msg.status)}">${escapeHtml(msg.status)}</span>`
    : "";

  const artifactsHtml =
    msg.artifacts && msg.artifacts.length > 0
      ? `<div class="artifacts">${msg.artifacts.map(renderArtifactCard).join("")}</div>`
      : "";

  const dispatchHtml = showDispatchCard
    ? `
      <div class="dispatch-card">
        <span>
          ${
            canExecuteLocally()
              ? state.autoFailedIds.has(msg.messageId)
                ? L.dispatchAutoFailed
                : L.dispatchAutoOff(msg.senderHandle, s.assignedHandle ?? "")
              : L.dispatchNoChat
          }
        </span>
        ${
          canExecuteLocally()
            ? `<div class="dispatch-actions">
                <button class="small primary" data-run-prompt="${escapeHtml(msg.messageId)}">${L.run}</button>
                <button class="small danger" data-decline-prompt="${escapeHtml(msg.messageId)}">${L.decline}</button>
              </div>`
            : ""
        }
      </div>
    `
    : "";

  const senderLabel = msg.type === "reply" ? `${msg.senderHandle}_AI` : msg.senderHandle;

  return `
    <article class="${classes.join(" ")}">
      <div class="msg-meta">
        <div>
          <span class="msg-sender">@${escapeHtml(senderLabel)}</span>
          <span class="badge">→ @${escapeHtml(msg.targetHandle)}</span>
          ${statusBadge}
        </div>
        <span>${new Date(msg.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
      </div>
      <div class="msg-body">${renderMarkdown(msg.text ?? "")}</div>
      ${artifactsHtml}
      ${dispatchHtml}
    </article>
  `;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand inside sandboxed iframes.
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function bindCommonEvents(): void {
  document.getElementById("sel-lang")?.addEventListener("change", (ev) => {
    const val = (ev.target as HTMLSelectElement).value;
    if (val === "auto") {
      state.langPref = "auto";
      state.lang = detectLocale(app.getHostContext()?.locale);
    } else if (val === "en" || val === "tr" || val === "de" || val === "es" || val === "fr") {
      state.langPref = val;
      state.lang = val;
    }
    render();
  });
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;
  const s = state.snapshot;
  const L = t();

  if (!s.roomCode) {
    root.innerHTML = `
      <div class="topbar">
        <div class="topbar-left">
          <span class="brand">AIchat_handshake</span>
          <span class="badge">E2EE</span>
        </div>
        <div class="topbar-right">
          <span class="muted">${L.subtitle}</span>
          ${renderLangSelect()}
        </div>
      </div>
      <div class="setup">
        ${state.errorMessage ? `<div class="banner error">${escapeHtml(state.errorMessage)}</div>` : ""}
        ${state.statusMessage ? `<div class="banner info">${escapeHtml(state.statusMessage)}</div>` : ""}
        <div class="setup-card">
          <div class="setup-tabs">
            <button id="tab-create" class="${state.mode === "create" ? "active" : ""}">${L.createTab}</button>
            <button id="tab-join" class="${state.mode === "join" ? "active" : ""}">${L.joinTab}</button>
          </div>
          ${
            state.mode === "join"
              ? `<div class="field">
                  <label for="inp-room-code">${L.roomCodeLabel}</label>
                  <input id="inp-room-code" placeholder="HSK-XXXX-XX" autocomplete="off" />
                </div>`
              : ""
          }
          <div class="field">
            <label for="inp-password">${L.passwordLabel}</label>
            <div class="field-row">
              <input id="inp-password" type="password" placeholder="${L.passwordPlaceholder}" autocomplete="off" />
              <button id="btn-toggle-pw" type="button">${L.show}</button>
              ${state.mode === "create" ? `<button id="btn-gen-pw" type="button">${L.generate}</button>` : ""}
            </div>
          </div>
          <div class="field">
            <label for="inp-handle">${L.handleLabel}</label>
            <input id="inp-handle" placeholder="${L.handlePlaceholder}" value="${escapeHtml(s.assignedHandle ?? "")}" />
          </div>
          <details>
            <summary class="muted" style="cursor:pointer;">${L.advancedRelay}</summary>
            <div class="field" style="margin-top:6px;">
              <input id="inp-relay-url" value="${escapeHtml(s.relayUrl)}" placeholder="${escapeHtml(DEFAULT_RELAY_URL)}" />
            </div>
          </details>
          <button id="btn-submit-room" class="primary" ${state.busy ? "disabled" : ""}>
            ${state.mode === "create" ? L.startRoom : L.connectRoom}
          </button>
        </div>
        <div class="setup-highlights">
          <div class="highlight-item"><strong>${L.hlHostTitle}</strong>${L.hlHostBody}</div>
          <div class="highlight-item"><strong>${L.hlMentionTitle}</strong>${L.hlMentionBody}</div>
          <div class="highlight-item"><strong>${L.hlCryptoTitle}</strong>${L.hlCryptoBody}</div>
        </div>
      </div>
    `;
    bindCommonEvents();
    bindSetupEvents();
    return;
  }

  const dotClass = s.connected ? "dot online" : s.reconnecting ? "dot reconnecting" : "dot";
  const statusText = s.connected ? L.connected : s.reconnecting ? L.reconnecting : L.offline;
  const chipsHtml = s.participants
    .map(
      (p) =>
        `<button class="small" data-insert-mention="@${escapeHtml(p.handle)} ">@${escapeHtml(p.handle)}</button>`
    )
    .join("");

  const participantsHtml = s.participants
    .map((p) => {
      const isSelf = p.id === s.participantId;
      const canKick = s.role === "host" && !isSelf && p.role === "guest";
      return `<span class="pill ${isSelf ? "self" : ""}">
        <span class="dot ${p.online ? "online" : ""}"></span>
        @${escapeHtml(p.handle)} <span class="muted">(${p.role})</span>
        ${canKick ? `<button class="kick-btn" title="${L.kickTitle}" data-kick-id="${escapeHtml(p.id)}">✕</button>` : ""}
      </span>`;
    })
    .join("");

  root.innerHTML = `
    <div class="topbar">
      <div class="topbar-left">
        <span class="${dotClass}"></span>
        <span class="brand">AIchat_handshake</span>
        <span class="room-code">${escapeHtml(s.roomCode)}</span>
        <button id="btn-copy-room" class="small">${L.copyCode}</button>
        <span class="muted">${statusText}</span>
      </div>
      <div class="topbar-right">
        ${renderLangSelect()}
        <button id="btn-leave-room" class="small danger">${s.role === "host" ? L.closeRoom : L.leaveRoom}</button>
      </div>
    </div>
    <div class="participants-bar">${participantsHtml}</div>
    <div class="security-bar">
      <label title="${L.modeTooltip}">${L.modeLabel}
        <select id="sel-security">
          <option value="safe_chat" ${s.settings.securityMode === "safe_chat" ? "selected" : ""}>${L.safeChat}</option>
          <option value="approval" ${s.settings.securityMode === "approval" ? "selected" : ""}>${L.approvalMode}</option>
        </select>
      </label>
      <label title="${L.autoRunTooltip}"><input id="chk-autorun" type="checkbox" ${s.settings.autoRunSafe ? "checked" : ""} /> ${L.autoRun}</label>
      <label title="${L.remoteTriggerTooltip}"><input id="chk-allow-remote" type="checkbox" ${s.settings.allowRemoteTrigger ? "checked" : ""} /> ${L.remoteTrigger}</label>
    </div>
    ${
      state.canSendMessage &&
      s.ownerKind === "attached_chat" &&
      s.ownerPanelId &&
      s.ownerPanelId !== PANEL_ID
        ? `<div class="banner info" style="margin:6px 12px 0; display:flex; align-items:center; justify-content:space-between; gap:8px;">
            <span>${L.viewerOnlyBanner}</span>
            <button id="btn-bind-chat" class="small">${L.bindToThisChat}</button>
          </div>`
        : !state.canSendMessage
          ? s.sidecarDispatchAvailable
            ? `<div class="banner info" style="margin:6px 12px 0;">${
                state.ensuringRoom
                  ? L.autoChatCreating
                  : s.linkedConversationId
                    ? L.autoChatLinked
                    : L.autoChatReady
              }</div>`
            : `<div class="banner info" style="margin:6px 12px 0;">${L.chatNotStartedBanner}</div>`
          : ""
    }
    ${state.errorMessage ? `<div class="banner error" style="margin:6px 12px 0;">${escapeHtml(state.errorMessage)}</div>` : ""}
    <div class="feed" id="feed">
      ${
        s.messages.length === 0
          ? `<div class="empty-feed">${L.emptyFeed}</div>`
          : s.messages.map(renderMessage).join("")
      }
    </div>
    <div class="composer ${state.dragOver ? "drag-over" : ""}" id="composer">
      <div class="chips">
        <div class="chip-group">${chipsHtml}</div>
        <span id="target-preview" class="target-preview"></span>
      </div>
      ${
        state.pendingAttachments.length > 0 || state.compressingFiles
          ? `<div class="pending-attachments">
              ${state.pendingAttachments
                .map((att) => {
                  const kb = (att.sizeBytes / 1024).toFixed(1);
                  const thumb = att.isImage
                    ? `<img class="pending-thumb" src="data:${escapeHtml(att.mimeType)};base64,${escapeHtml(att.contentBase64)}" alt="${escapeHtml(att.name)}" />`
                    : `<span>📄</span>`;
                  return `<span class="pending-chip">
                    ${thumb}
                    <span class="pending-chip-name" title="${escapeHtml(att.name)}">${escapeHtml(att.name)} (${kb} KB)</span>
                    <button class="pending-remove" type="button" title="${L.removeAttachment}" data-remove-att="${escapeHtml(att.id)}">✕</button>
                  </span>`;
                })
                .join("")}
              ${state.compressingFiles ? `<span class="muted">${L.attachCompressing}</span>` : ""}
            </div>`
          : ""
      }
      <div class="composer-row">
        <input id="inp-file" type="file" multiple style="display:none" />
        <button id="btn-attach" type="button" class="attach-btn" title="${L.attachTitle}" ${state.compressingFiles ? "disabled" : ""}>📎</button>
        <textarea id="inp-composer" placeholder="${state.dragOver ? L.dropFilesHint : L.composerPlaceholder}">${escapeHtml(composerDraft)}</textarea>
        <button id="btn-send" class="primary" ${state.compressingFiles ? "disabled" : ""}>${L.send}</button>
      </div>
    </div>
  `;

  bindCommonEvents();
  bindRoomEvents();
  updateTargetPreview();
  const feed = document.getElementById("feed");
  if (feed) feed.scrollTop = feed.scrollHeight;
}

function bindSetupEvents(): void {
  document.getElementById("tab-create")?.addEventListener("click", () => {
    state.mode = "create";
    state.errorMessage = null;
    render();
  });
  document.getElementById("tab-join")?.addEventListener("click", () => {
    state.mode = "join";
    state.errorMessage = null;
    render();
  });
  document.getElementById("btn-toggle-pw")?.addEventListener("click", (ev) => {
    const pwInput = document.getElementById("inp-password") as HTMLInputElement | null;
    const btn = ev.currentTarget as HTMLButtonElement | null;
    if (!pwInput || !btn) return;
    if (pwInput.type === "password") {
      pwInput.type = "text";
      btn.textContent = t().hide;
    } else {
      pwInput.type = "password";
      btn.textContent = t().show;
    }
  });
  document.getElementById("btn-gen-pw")?.addEventListener("click", () => {
    const pwInput = document.getElementById("inp-password") as HTMLInputElement | null;
    if (pwInput) {
      pwInput.value = generatePassword();
      pwInput.type = "text";
      const toggle = document.getElementById("btn-toggle-pw");
      if (toggle) toggle.textContent = t().hide;
    }
  });
  document.getElementById("btn-submit-room")?.addEventListener("click", async () => {
    const password = (document.getElementById("inp-password") as HTMLInputElement | null)?.value.trim() ?? "";
    const handle = (document.getElementById("inp-handle") as HTMLInputElement | null)?.value.trim() ?? "";
    const relayUrl = (document.getElementById("inp-relay-url") as HTMLInputElement | null)?.value.trim() ?? "";
    const roomCode = (document.getElementById("inp-room-code") as HTMLInputElement | null)?.value.trim() ?? "";

    state.busy = true;
    state.errorMessage = null;
    render();
    try {
      const ownerKind = state.canSendMessage
        ? "attached_chat"
        : state.snapshot.sidecarDispatchAvailable
          ? "sidecar"
          : undefined;
      const ownerArgs = {
        ...(ownerKind ? { ownerKind } : {}),
        ...(ownerKind === "attached_chat" ? { panelId: PANEL_ID } : {})
      };
      if (state.mode === "create") {
        await callAppTool("handshake_create_room", {
          password,
          ...(handle ? { handle } : {}),
          ...(relayUrl ? { relayUrl } : {}),
          ...ownerArgs
        });
      } else {
        await callAppTool("handshake_join_room", {
          roomCode,
          password,
          ...(handle ? { handle } : {}),
          ...(relayUrl ? { relayUrl } : {}),
          ...ownerArgs
        });
      }
      await hydrate();
    } catch (err) {
      state.errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      state.busy = false;
      render();
    }
  });
}

function bindRoomEvents(): void {
  document.getElementById("btn-copy-room")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement | null;
    if (state.snapshot.roomCode) {
      let ok = await copyText(state.snapshot.roomCode);
      if (!ok) {
        try {
          const res = await callAppTool<{ copied: boolean }>("app_copy_room_code", {});
          ok = Boolean(res.copied);
        } catch {
          ok = false;
        }
      }
      if (btn) {
        btn.textContent = ok ? t().copied : t().copyFailed;
        setTimeout(() => (btn.textContent = t().copyCode), 1500);
      }
    }
  });
  document.getElementById("btn-bind-chat")?.addEventListener("click", async () => {
    try {
      const res = await callAppTool<{ snapshot: RoomSnapshot }>("app_bind_chat", {
        panelId: PANEL_ID
      });
      if (res.snapshot) {
        state.snapshot = res.snapshot;
      } else {
        await hydrate();
      }
      render();
    } catch (err) {
      state.errorMessage = err instanceof Error ? err.message : String(err);
      render();
    }
  });
  document.getElementById("btn-leave-room")?.addEventListener("click", async () => {
    const leavingRoomCode = state.snapshot.roomCode;
    try {
      await callAppTool("handshake_leave_room", { closeRoom: state.snapshot.role === "host" });
      if (leavingRoomCode) state.ensuredRooms.delete(leavingRoomCode);
      await hydrate();
    } catch (err) {
      state.errorMessage = err instanceof Error ? err.message : String(err);
      render();
    }
  });
  document.getElementById("sel-security")?.addEventListener("change", async (ev) => {
    const mode = (ev.target as HTMLSelectElement).value as SecurityMode;
    try {
      const res = await callAppTool<{ settings: SecuritySettings }>("app_set_security", { securityMode: mode });
      state.snapshot.settings = res.settings;
    } catch (err) {
      state.errorMessage = err instanceof Error ? err.message : String(err);
      render();
    }
  });
  document.getElementById("chk-autorun")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    const res = await callAppTool<{ settings: SecuritySettings }>("app_set_security", { autoRunSafe: checked });
    state.snapshot.settings = res.settings;
  });
  document.getElementById("chk-allow-remote")?.addEventListener("change", async (ev) => {
    const checked = (ev.target as HTMLInputElement).checked;
    const res = await callAppTool<{ settings: SecuritySettings }>("app_set_security", { allowRemoteTrigger: checked });
    state.snapshot.settings = res.settings;
  });

  document.querySelectorAll<HTMLButtonElement>("[data-kick-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.kickId;
      if (!id) return;
      try {
        await callAppTool("app_kick_guest", { participantId: id });
      } catch (err) {
        state.errorMessage = err instanceof Error ? err.message : String(err);
        render();
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-insert-mention]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mention = btn.dataset.insertMention ?? "";
      composerDraft = `${mention}${composerDraft}`;
      render();
      (document.getElementById("inp-composer") as HTMLTextAreaElement | null)?.focus();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-run-prompt]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.runPrompt;
      if (!id) return;
      const msg = state.snapshot.messages.find((m) => m.messageId === id);
      if (!msg) return;
      const claim = await callAppTool<{ claimed: boolean }>("app_mark_dispatched", {
        messageId: id,
        panelId: PANEL_ID
      }).catch(() => ({ claimed: false }));
      if (!claim.claimed) {
        await hydrate();
        return;
      }
      state.dispatchedIds.add(id);
      const ok = await dispatchToHostConversation(msg.text ?? "", {
        isRemote: true,
        messageId: msg.messageId,
        senderHandle: msg.senderHandle
      });
      if (!ok) {
        state.dispatchedIds.delete(id);
        await callAppTool("app_mark_dispatched", { messageId: id, release: true }).catch(() => {});
        state.errorMessage = t().remoteDispatchDeclined;
      }
      render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-decline-prompt]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.declinePrompt;
      if (!id) return;
      state.declinedIds.add(id);
      try {
        await callAppTool("app_decline_prompt", { messageId: id });
      } catch (err) {
        state.errorMessage = err instanceof Error ? err.message : String(err);
      }
      render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-download-artifact]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.downloadArtifact;
      if (!id) return;
      try {
        const res = await callAppTool<{ name: string; mimeType: string; contentBase64: string }>(
          "app_export_artifact",
          { artifactId: id, mode: "download_payload" }
        );
        const { safeName, isExecutableRisk } = sanitizeArtifactFilename(res.name);
        if (
          isExecutableRisk &&
          typeof window !== "undefined" &&
          !window.confirm(t().artifactConfirm(safeName))
        ) {
          return;
        }
        const binary = atob(res.contentBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: "application/octet-stream" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = safeName;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch (err) {
        state.errorMessage = err instanceof Error ? err.message : String(err);
        render();
      }
    });
  });

  document.querySelectorAll<HTMLButtonElement>(".copy-code").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const code = btn.parentElement?.querySelector("code")?.textContent ?? "";
      const ok = await copyText(code);
      btn.textContent = ok ? t().copied : t().copyFailed;
      setTimeout(() => (btn.textContent = t().copy), 1200);
    });
  });

  const fileInput = document.getElementById("inp-file") as HTMLInputElement | null;
  document.getElementById("btn-attach")?.addEventListener("click", () => {
    fileInput?.click();
  });
  fileInput?.addEventListener("change", () => {
    if (fileInput.files && fileInput.files.length > 0) {
      void ingestFiles(fileInput.files);
      fileInput.value = "";
    }
  });
  document.querySelectorAll<HTMLButtonElement>("[data-remove-att]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.removeAtt;
      if (!id) return;
      state.pendingAttachments = state.pendingAttachments.filter((a) => a.id !== id);
      render();
    });
  });

  const composerEl = document.getElementById("composer");
  composerEl?.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    if (!state.dragOver) {
      state.dragOver = true;
      composerEl.classList.add("drag-over");
    }
  });
  composerEl?.addEventListener("dragleave", (ev) => {
    if (ev.target === composerEl) {
      state.dragOver = false;
      composerEl.classList.remove("drag-over");
    }
  });
  composerEl?.addEventListener("drop", (ev) => {
    ev.preventDefault();
    state.dragOver = false;
    composerEl.classList.remove("drag-over");
    if (ev.dataTransfer?.files && ev.dataTransfer.files.length > 0) {
      void ingestFiles(ev.dataTransfer.files);
    }
  });

  const textarea = document.getElementById("inp-composer") as HTMLTextAreaElement | null;
  textarea?.addEventListener("input", () => {
    composerDraft = textarea.value;
    updateTargetPreview();
  });
  textarea?.addEventListener("paste", (ev) => {
    const items = ev.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      ev.preventDefault();
      void ingestFiles(files);
    }
  });
  textarea?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      void sendComposerMessage();
    }
  });
  document.getElementById("btn-send")?.addEventListener("click", () => void sendComposerMessage());
}

async function sendComposerMessage(): Promise<void> {
  const rawText = composerDraft.trim();
  const attachmentsToSend = state.pendingAttachments.map((a) => ({ ...a }));
  if (!rawText && attachmentsToSend.length === 0) return;
  const text = rawText || t().attachedFallback;
  composerDraft = "";
  state.pendingAttachments = [];
  state.errorMessage = null;
  render();
  try {
    const res = await callAppTool<{
      messageId: string;
      routedToSelf: boolean;
      targetOnline: boolean;
      targetHandle: string;
    }>("app_send_message", {
      text,
      ...(attachmentsToSend.length > 0
        ? {
            attachments: attachmentsToSend.map((a) => ({
              name: a.name,
              mimeType: a.mimeType,
              contentBase64: a.contentBase64
            }))
          }
        : {})
    });
    if (res.routedToSelf) {
      if (!isDispatchOwner()) {
        if (!canExecuteLocally()) {
          state.errorMessage = t().chatNotStartedError;
        }
      } else {
        const claim = await callAppTool<{ claimed: boolean }>("app_mark_dispatched", {
          messageId: res.messageId,
          panelId: PANEL_ID
        }).catch(() => ({ claimed: false }));
        if (claim.claimed) {
          state.dispatchedIds.add(res.messageId);
          // Local self-routed panel prompt: include messageId for 1-step reply WITHOUT remote sentinel or tool lock.
          const ok = await dispatchToHostConversation(text, { isRemote: false, messageId: res.messageId });
          if (!ok) {
            state.dispatchedIds.delete(res.messageId);
            await callAppTool("app_mark_dispatched", { messageId: res.messageId, release: true }).catch(() => {});
            state.errorMessage = t().localDispatchError;
          }
        }
      }
    } else if (!res.targetOnline) {
      state.errorMessage = t().targetOffline(res.targetHandle);
    }
    await hydrate();
  } catch (err) {
    composerDraft = rawText;
    state.pendingAttachments = attachmentsToSend;
    state.errorMessage = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function hydrate(): Promise<void> {
  try {
    const snap = await callAppTool<RoomSnapshot>("app_get_state", {
      panelId: PANEL_ID,
      canSendMessage: state.canSendMessage
    });
    state.snapshot = snap;
    if (snap.roomCode) {
      void ensureRoomConversationIfNeeded();
    }
    for (const msg of snap.messages) {
      void maybeAutoDispatch(msg);
    }
    render();
  } catch (err) {
    state.errorMessage = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function startPollLoop(): Promise<void> {
  if (pollActive) return;
  pollActive = true;
  while (pollActive) {
    try {
      const res = await callAppTool<{
        cursor: number;
        events: Array<{ cursor: number; kind: string; payload: unknown }>;
      }>("app_poll_events", {
        cursor: state.snapshot.cursor,
        timeoutMs: 25000,
        panelId: PANEL_ID,
        canSendMessage: state.canSendMessage
      });
      if (res.events && res.events.length > 0) {
        await hydrate();
      } else {
        state.snapshot.cursor = res.cursor;
      }
    } catch {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function boot(): Promise<void> {
  app.ontoolresult = (result) => {
    const structured = getStructured<{ snapshot?: RoomSnapshot }>(result);
    if (structured?.snapshot) {
      state.snapshot = structured.snapshot;
      render();
    }
  };
  app.onhostcontextchanged = () => applyThemeFromContext();

  await app.connect();
  applyThemeFromContext();
  state.canSendMessage = Boolean(app.getHostCapabilities()?.message);
  await hydrate();
  void startPollLoop();
}

void boot();
