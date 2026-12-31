package com.yali.socialsdetox

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.app.NotificationManagerCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.security.MessageDigest

/**
 * Notifications of Instagram messages: who wrote and what, and a tap opens the chat. Instagram's
 * website can send notifications to a browser; here the app has an address at Google's push service as
 * Chrome does (GooglePush), and gives it to Instagram from a hidden page as a desktop browser gets it
 * (SignUpPage), with this phone's public key. From then on Instagram encrypts each notification for this
 * phone, Google passes it on, and PushReceiver opens and shows it. Nothing runs here in the meantime, and
 * there's no server of the app's own. (The iPhone app's MessageAlerts.swift needs a relay for the same.)
 */
@SuppressLint("StaticFieldLeak", "SetJavaScriptEnabled")
object MessageAlerts {
    const val OPEN = "com.yali.socialsdetox.CHAT"
    private const val HOUR = 3_600_000L
    /** Instagram's public key for web notifications, unless the filters say another. */
    private const val KEY = "BIBn3E_rWTci8Xn6P9Xj3btShT85Wdtne0LtwNUyRQ5XjFNkuTq9j4MPAVLvAFhXrUU1A9UxyxBA7YIOjqDIDHI"

    /** The app while it's in front of you. */
    private var front: MainActivity? = null
    private var working = false
    private var lastTry = 0L
    private var status = "nothing yet"
    @Volatile var lastMessage = 0L
    /** For the emulator test: answers in place of Instagram's website on the hidden page. */
    @Volatile internal var standIn: ((WebResourceRequest) -> WebResourceResponse?)? = null

    private class Rules(o: JSONObject) {
        val path: String = o.optString("path", "/api/v1/web/push/register/")
        /** Instagram is told again this often: it sometimes stops sending without a word. */
        val every = (o.optDouble("every", 12.0) * HOUR).toLong()
        val key: String = o.optString("key").ifEmpty { KEY }
        /** What the hidden page says it is, if not Chrome on a computer. */
        val agent: String = o.optString("androidAgent")
        val headers: String = (o.optJSONObject("headers") ?: JSONObject()).toString()
        val inbox: String = o.optString("inbox", "/api/v1/direct_v2/inbox/?persistentBadging=true&folder=&limit=20&thread_message_limit=1")
    }

    private fun rules(a: MainActivity) =
        Rules(runCatching { JSONObject(a.filters.rulesJSON).getJSONObject("instagram").getJSONObject("push") }.getOrDefault(JSONObject()))

    private fun cookies(): Map<String, String> = (CookieManager.getInstance().getCookie("${PushNote.SITE}/") ?: "").split(";")
        .mapNotNull { c -> c.indexOf('=').takeIf { it > 0 }?.let { c.substring(0, it).trim() to c.substring(it + 1).trim() } }.toMap()

    private fun script(a: Context, name: String) = a.assets.open(name).bufferedReader().use { it.readText() }

    // MARK: - The setting

    /** Turns the setting on or off. Hands back what's in the way, if anything is. */
    fun set(a: MainActivity, on: Boolean, done: (String?) -> Unit) {
        if (!on) {
            a.updatePrefs(a.prefs.copy(messageAlerts = false))
            following++
            MessageLook.clear(a, all = true)
            // Google drops the address, so what Instagram still sends goes nowhere
            PushStore.channel(a)?.let { GooglePush.ask(a, rules(a).key, it, giveUp = true) { _, _ -> } }
            PushStore.wipe(a)
            status = "turned off"
            return done(null)
        }
        a.askForNotifications { allowed ->
            if (!allowed) return@askForNotifications done("Allow notifications for Socials in Android's settings first.")
            a.updatePrefs(a.prefs.copy(messageAlerts = true))
            signUp(a, "turned on", true) { problem ->
                done(problem)
                if (problem == null) look(a, "turned on") {}
            }
        }
    }

    /** Tells Instagram where to send notifications and reads the latest chats, if it's time to. */
    fun sync(a: MainActivity, why: String) {
        if (!a.prefs.messageAlerts || a.isDestroyed) return
        signUp(a, why, false) {}
        if (System.currentTimeMillis() - lastLook > 600_000) look(a, why) {}
    }

    private fun signUp(a: MainActivity, why: String, force: Boolean, done: (String?) -> Unit) {
        val now = System.currentTimeMillis()
        if (working && force) {   // off and on again: the one under way ends first
            a.main.postDelayed({ if (a.prefs.messageAlerts) signUp(a, why, true, done) else done(null) }, 1000)
            return
        }
        if (working || (!force && now - lastTry < 60_000)) return done(null)
        val rules = rules(a)
        val user = cookies()["ds_user_id"] ?: ""
        if (user.isEmpty()) { status = "not signed in to Instagram"; return done("Sign in to Instagram first.") }
        val keys = PushStore.keysOrNew(a)
        val agent = rules.agent.ifEmpty { desktopAgent(a) }
        val mark = MessageDigest.getInstance("SHA-256").digest("$user|${PushCrypto.text(keys.public)}|${rules.key}|${rules.headers}".toByteArray())
            .take(8).joinToString("") { "%02x".format(it) }
        val last = String(PushStore.read(a, "done") ?: ByteArray(0)).split(" ")
        if (!force && last.size == 2 && last[0] == mark && now - (last[1].toLongOrNull() ?: 0) < rules.every) return done(null)
        working = true
        lastTry = now
        val time = java.text.DateFormat.getDateTimeInstance().format(java.util.Date())
        status = "being told since $time ($why)"
        fun over(text: String, problem: String?) { working = false; status = "$text on $time ($why)"; done(problem) }
        GooglePush.ask(a, rules.key, PushStore.channelOrNew(a)) { endpoint, trouble ->
            if (endpoint == null) return@ask over("no address from Google: $trouble",
                if (trouble == GooglePush.NONE) "This phone has no Google Play services, which notifications need." else "Google didn't answer. It's tried again the next time you open Instagram.")
            // a new address is refused for its first few seconds, and Instagram may give up on one that is
            a.main.postDelayed({ tell(a, rules, agent, keys, endpoint, mark, ::over) }, if (last.size == 2) 0L else 8000L)
        }
    }

    /** Gives Instagram the address. */
    private fun tell(a: MainActivity, rules: Rules, agent: String, keys: PushKeys, endpoint: String, mark: String, over: (String, String?) -> Unit) {
        // (turned off meanwhile, and maybe on again: these keys are gone then)
        if (a.isDestroyed || !a.prefs.messageAlerts || PushStore.keys(a)?.auth?.contentEquals(keys.auth) != true) return over("stopped", null)
        SignUpPage(a, agent).run({
            val jar = cookies()   // read here: loading the page can renew it
            val given = listOf(rules.path, endpoint, PushCrypto.text(keys.public), PushCrypto.text(keys.auth), jar["csrftoken"] ?: "", jar["mid"] ?: "")
            call(script(a, "push-register.js"), "path, endpoint, p256dh, auth, csrf, mid, more", given.joinToString { JSONObject.quote(it) } + ", " + rules.headers)
        }) { answer, problem ->
            if (problem != null) return@run over("the desktop page didn't work ($problem)", "Instagram's page didn't load. It's tried again the next time you open Instagram.")
            val o = runCatching { JSONObject(answer) }.getOrDefault(JSONObject())
            val detail = "HTTP ${o.optInt("http")}, ${o.optString("had", "?")}"
            if (o.optBoolean("ok") && a.prefs.messageAlerts) {
                PushStore.write(a, "done", "$mark ${System.currentTimeMillis()}".toByteArray())
                over("Instagram said ok ($detail)", null)
            } else over("Instagram refused ($detail): ${o.optString("text").take(160)}", "Instagram didn't accept it. Settings, Share diagnostics says more.")
        }
    }

    /** One of the scripts shared with the iPhone app (the body of an async function), with its arguments; its text goes to `answer`. */
    private fun call(script: String, names: String, values: String, answer: String = "window.__socialsDone.answer(text)"): String =
        "(function () { var done = function (text) { $answer; };\n(async ($names) => {\n$script\n})($values).then(function (t) { done(String(t)); }, " +
            "function (e) { done(JSON.stringify({ ok: false, http: 0, problem: String(e), text: String(e), threads: [] })); }); })();"

    private fun desktopAgent(c: Context): String {
        val version = Regex("Chrome/([0-9]+)").find(WebSettings.getDefaultUserAgent(c))?.groupValues?.get(1) ?: "140"
        return "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/$version.0.0.0 Safari/537.36"
    }

    /**
     * Instagram's website as a desktop browser gets it, out of sight and only for as long as signing up
     * takes: the page alone, without its scripts, pictures and videos (the sign-up reads what it needs from
     * the page's text). It's signed in like the page you see, whose cookies it shares.
     */
    private class SignUpPage(private val a: MainActivity, agent: String) {
        private val web = WebView(a)
        private var done: ((String, String?) -> Unit)? = null
        private var ran = false

        init {
            val s = web.settings
            s.javaScriptEnabled = true
            s.domStorageEnabled = true
            s.userAgentString = agent
            if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
                runCatching { WebSettingsCompat.setRequestedWithHeaderOriginAllowList(s, emptySet()) }
            }
            if (WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) runCatching {
                WebSettingsCompat.setUserAgentMetadata(s, androidx.webkit.UserAgentMetadata.Builder(WebSettingsCompat.getUserAgentMetadata(s))
                    .setMobile(false).setPlatform("Linux").setPlatformVersion("").setModel("").build())
            }
            web.layout(0, 0, 1280, 800)
            web.addJavascriptInterface(this, "__socialsDone")
        }

        @JavascriptInterface
        fun answer(text: String) { a.main.post { finish(text, null) } }

        fun run(js: () -> String, done: (String, String?) -> Unit) {
            this.done = done
            web.webViewClient = object : WebViewClient() {
                /** Only Instagram's site: nothing may open an app or another site from here. */
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                    request.isForMainFrame && !(request.url.scheme == "https" && Site.matches(request.url.host?.lowercase() ?: "", listOf("instagram.com")))

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                    standIn?.invoke(request) ?: if (request.isForMainFrame || request.url.path?.startsWith("/api/v1/web/") == true) null else a.ads.emptyResponse()

                override fun onPageFinished(view: WebView, url: String?) {
                    if (ran || this@SignUpPage.done == null) return
                    val at = Uri.parse(url ?: "")
                    if (at.host != "www.instagram.com" || at.path?.startsWith("/accounts/login") == true) return finish("", "it went to ${at.host}")
                    ran = true
                    view.evaluateJavascript(js(), null)
                }

                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                    if (request.isForMainFrame) finish("", "error ${error.errorCode}")
                }

                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean { finish("", "the page was closed"); return true }
            }
            web.loadUrl("${PushNote.SITE}/")
            a.main.postDelayed({ finish("", if (ran) "no answer" else "30 seconds") }, 45_000)
        }

        private fun finish(text: String, problem: String?) {
            val done = this.done ?: return
            this.done = null
            a.main.post { runCatching { web.stopLoading(); web.destroy() } }
            done(text, problem)
        }
    }

    // MARK: - The chats

    private var lastLook = 0L
    private var lookNote = "not looked yet"
    private var lookId = 0
    private var lookDone: ((List<Chat>?) -> Unit)? = null

    /** Reads the latest chats in Instagram's page, if it's there: a tap can then open the right one. */
    private fun look(a: MainActivity, why: String, done: (List<Chat>?) -> Unit) {
        val web = a.holders[Site.INSTAGRAM]?.web
        if (Uri.parse(web?.url ?: "").host != "www.instagram.com" || lookDone != null) return done(null)
        lastLook = System.currentTimeMillis()
        val id = ++lookId
        lookDone = done
        lookNote = "no answer ($why)"
        val answer = "window.__detoxBridge.postMessage(JSON.stringify({ type: 'socialsChats', id: $id, text: text }))"
        a.run(web, call(script(a, "inbox-look.js"), "path, csrf", JSONObject.quote(rules(a).inbox) + ", " + JSONObject.quote(cookies()["csrftoken"] ?: ""), answer))
        a.main.postDelayed({ if (id == lookId) { lookDone?.let { lookDone = null; it(null) } } }, 15_000)
    }

    /** The page's answer. */
    fun message(a: MainActivity, h: MainActivity.Holder, type: String, body: JSONObject): Boolean {
        if (type == "page" && h.site == Site.INSTAGRAM) a.main.post { looked(a) }
        if (type != "socialsChats") return false
        val done = lookDone
        if (h !== a.holders[Site.INSTAGRAM] || body.optInt("id") != lookId || done == null) return true
        lookDone = null
        val o = runCatching { JSONObject(body.optString("text")) }.getOrDefault(JSONObject())
        val chats = Chat.list(o.optJSONArray("threads"))
        lookNote = "${chats.size} chats (HTTP ${o.optInt("http")}${o.optString("problem").let { if (it.isEmpty()) "" else ", ${it.take(80)}" }})"
        if (chats.isNotEmpty() && a.prefs.messageAlerts) PushStore.keep(a, chats.filter { it.ids.isNotEmpty() })
        done(chats.ifEmpty { null })
        return true
    }

    // MARK: - A tapped notification's chat

    private var following = 0
    private var tapNote = "none"

    /** A tapped notification: its chat, or the list of chats and from there its chat once the page can say which it is. */
    fun open(a: MainActivity, intent: Intent) {
        // (opened again from the list of recent apps, long after the tap)
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        val hint = ChatHint.unpack(intent.getStringExtra("chat")) ?: ChatHint()
        val given = intent.getStringExtra("url")?.takeIf { it.startsWith("${PushNote.SITE}/") } ?: "${PushNote.SITE}/direct/inbox/"
        val known = Chat.match(PushStore.chats(a), hint)
        val first = (known?.ids ?: hint.numbers).firstOrNull()?.takeIf { Chat.address(it) != null }
        tapNote = if (known != null) "known chat" else if (first != null) "by the notification's number" else "no number"
        val token = ++following
        a.main.post { a.open(first?.let { Chat.address(it) } ?: given, Site.INSTAGRAM) }
        if (hint != ChatHint()) follow(a, hint, listOfNotNull(first), token, System.currentTimeMillis(), 0L, false)
    }

    /** Instagram goes to the list of chats when it doesn't know a number: then the next one is tried. */
    private fun follow(a: MainActivity, hint: ChatHint, tried: List<String>, token: Int, start: Long, calm: Long, there: Boolean) {
        a.main.postDelayed({
            val now = System.currentTimeMillis()
            if (token != following || a.isDestroyed || now - start > 25_000) return@postDelayed
            fun again(ids: List<String> = tried, still: Long = 0L, was: Boolean = there) = follow(a, hint, ids, token, start, still, was)
            val web = a.holders[Site.INSTAGRAM]?.web
            if (a.activeSite != Site.INSTAGRAM || web == null || web.progress < 100) return@postDelayed again()
            val path = Uri.parse(web.url ?: "").path ?: ""
            when {
                path.startsWith("/direct/t/") -> if (calm > 0 && now - calm > 2500) tapNote += ": opened" else again(still = if (calm > 0) calm else now, was = true)
                path.startsWith("/direct") -> look(a, "a tapped notification") { chats ->
                    if (token != following || Uri.parse(web.url ?: "").path != path) return@look
                    val ids = (Chat.match(chats ?: emptyList(), hint)?.ids ?: emptyList()) + hint.numbers
                    val next = ids.firstOrNull { it !in tried && Chat.address(it) != null }
                    if (next == null) { tapNote += ": Instagram went to the list, tried ${tried.size}, ${chats?.size ?: 0} chats"; return@look }
                    tapNote += ", then looked up"
                    a.open(Chat.address(next)!!, Site.INSTAGRAM)
                    again(tried + next, 0L, true)
                }
                there -> {}   // you've gone on to something else
                else -> again()
            }
        }, 400)
    }

    // MARK: - While you're in the app

    val readingMessages: Boolean get() = front?.let { a ->
        a.activeSite == Site.INSTAGRAM && !a.chooserShowing && Uri.parse(a.holders[Site.INSTAGRAM]?.web?.url ?: "").path?.startsWith("/direct") == true
    } ?: false

    /** Instagram's page moved, or the app came back: notifications of messages you're reading go. */
    fun looked(a: MainActivity) { if (a.prefs.messageAlerts && readingMessages) MessageLook.clear(a) }

    private var told = ""

    /**
     * The number on Instagram's messages button went up while you're in Instagram, but not in your messages.
     * Instagram may not send a notification then (you're there, after all): if none has come a few seconds
     * later, the app shows one itself.
     */
    fun unread(a: MainActivity, before: Int?, count: Int) {
        if (!a.prefs.messageAlerts || before == null || count <= before || front == null || a.activeSite != Site.INSTAGRAM || readingMessages) return
        a.main.postDelayed({
            if (System.currentTimeMillis() - lastMessage < 15_000 || readingMessages) return@postDelayed
            look(a, "a new message") { chats ->
                val now = System.currentTimeMillis()
                val chat = chats?.firstOrNull { c -> c.last?.let { !it.mine && Math.abs(now / 1000.0 - it.at) < 90 } == true } ?: return@look
                val last = chat.last!!
                val mark = "${chat.ids.firstOrNull()} ${last.at}"
                val person = chat.people.firstOrNull { it.id == last.user } ?: chat.people.firstOrNull()?.takeIf { !chat.group } ?: return@look
                if (mark == told) return@look
                told = mark
                val name = person.name.ifEmpty { person.full }
                val hint = ChatHint(links = chat.ids, user = person.id, names = listOf(if (chat.group) chat.title else name), group = chat.group)
                val app = a.applicationContext
                Thread {
                    MessageLook.message(app, "chat-" + (chat.ids.firstOrNull() ?: name), name, person.id, chat.title.takeIf { chat.group }, last.text, now,
                        PushStore.face(app, person.picture), "${PushNote.SITE}/direct/inbox/", hint)
                }.start()
            }
        }, 3000)
    }

    fun appResumed(a: MainActivity) {
        front = a
        if (!a.prefs.messageAlerts) return
        if (a.activeSite == Site.INSTAGRAM) live(a, true)
        looked(a)
        a.main.postDelayed({ if (front === a) sync(a, "back in the app") }, 3000)
    }

    /** Instagram's open connections are closed when you've left: otherwise you count as being there, and nothing is sent (detox.js, LIVE). */
    fun appPausing(a: MainActivity) {
        front = null
        if (a.prefs.messageAlerts) a.main.postDelayed({ if (front == null && !a.isDestroyed) live(a, false) }, 4000)
    }

    private fun live(a: MainActivity, on: Boolean) = a.run(a.holders[Site.INSTAGRAM]?.web, "window.__detox && window.__detox.live && window.__detox.live($on);")

    fun pageFinished(a: MainActivity, h: MainActivity.Holder) {
        if (h === a.holders[Site.INSTAGRAM] && a.prefs.messageAlerts) a.main.postDelayed({ if (front === a) sync(a, "Instagram's page loaded") }, 4000)
    }

    fun diagnostics(a: MainActivity): List<String> = listOf(
        "message notifications: ${if (a.prefs.messageAlerts) "on" else "off"}, Android: ${if (NotificationManagerCompat.from(a).areNotificationsEnabled()) "allowed" else "not allowed"}, keys ${if (PushStore.keys(a) != null) "yes" else "no"}",
        "  sign-up: $status",
        "  chats: $lookNote, kept ${PushStore.chats(a).size}; last tapped: $tapNote"
    ) + PushStore.logLines(a).map { "  $it" }
}
