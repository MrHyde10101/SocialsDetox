package com.yali.socialsdetox

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import androidx.webkit.ScriptHandler
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject

/**
 * The whole app: the home screen, the three sites (each a WebView that stays alive, so switching
 * keeps your place), the filter engine injected at document start, and the native side of the
 * page's messages. The Android counterpart of the iPhone app's ContentView + WebViewStore.
 */
class MainActivity : AppCompatActivity() {

    /** What a WebView is for. */
    enum class Role { SITE, MINI, SHEET }

    /** A WebView in its pull-to-refresh holder. */
    class Holder(val site: Site, val role: Role, val web: WebView, val refresh: SwipeRefreshLayout) {
        var script: ScriptHandler? = null
        var page: String = ""
        var share = false
    }

    @Volatile var prefs: Prefs = Prefs()
    lateinit var filters: FilterEngine
    lateinit var ads: AdBlocker
    val main = Handler(Looper.getMainLooper())

    val holders = HashMap<Site, Holder>()
    private val loaded = HashSet<Site>()
    var activeSite: Site? = null; private set
    /** This launch's name, for the pages (sound starts off in each launch; detox.js, SND): a new one
     *  once the app was closed for good, the same when Android closed it by itself in the background. */
    private var launchId = ""
    private var lastNativeRedirect: Pair<String, Long>? = null
    private val unread = HashMap<Site, Int>()
    private val edges = HashMap<Site, Pair<Int?, Int?>>()
    private val notes = ArrayList<String>()

    lateinit var root: FrameLayout; private set
    lateinit var webArea: FrameLayout; private set
    private lateinit var topStrip: View
    private lateinit var bottomStrip: View
    private lateinit var chooser: ChooserView
    private var insetTop = 0
    private var insetBottom = 0

    private var fullscreenView: View? = null
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private val fileChooser = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        filePathCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
        filePathCallback = null
    }

    private var askedForNotifications: ((Boolean) -> Unit)? = null
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        askedForNotifications?.invoke(granted)
        askedForNotifications = null
    }

    /** May the app show notifications? Android 13 and later ask you. */
    fun askForNotifications(done: (Boolean) -> Unit) {
        if (NotificationManagerCompat.from(this).areNotificationsEnabled()) return done(true)
        if (Build.VERSION.SDK_INT < 33) return done(false)
        askedForNotifications = done
        notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    private val documentStart by lazy { WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) }
    private val backgroundColor by lazy { ContextCompat.getColor(this, R.color.launch_background) }

    // MARK: - Lifecycle

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        launchId = savedInstanceState?.getString("launch") ?: java.util.UUID.randomUUID().toString()
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        prefs = Prefs.load(this)
        filters = FilterEngine(this)
        ads = AdBlocker(this)
        WebView.setWebContentsDebuggingEnabled(true)
        CookieManager.getInstance().setAcceptCookie(true)

        root = RootLayout(this)
        topStrip = View(this).apply { setBackgroundColor(backgroundColor) }
        bottomStrip = View(this).apply { setBackgroundColor(backgroundColor) }
        webArea = FrameLayout(this)
        root.addView(webArea, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(topStrip, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, Gravity.TOP))
        root.addView(bottomStrip, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, Gravity.BOTTOM))
        chooser = ChooserView(this,
            onChoose = { show(it) },
            onHome = { goHome(it); show(it) },
            onReload = { reload(it); show(it) },
            onSettings = { SettingsDialog.show(this) })
        root.addView(chooser, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)

        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            insetTop = bars.top
            insetBottom = maxOf(bars.bottom, ime.bottom)
            (topStrip.layoutParams as FrameLayout.LayoutParams).height = bars.top
            (bottomStrip.layoutParams as FrameLayout.LayoutParams).height = bars.bottom
            topStrip.requestLayout()
            bottomStrip.requestLayout()
            val lp = webArea.layoutParams as FrameLayout.LayoutParams
            lp.setMargins(bars.left, bars.top, bars.right, insetBottom)
            webArea.layoutParams = lp
            chooser.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            onInsetsChanged()
            WindowInsetsCompat.CONSUMED
        }

        for (site in Site.entries) holders[site] = makeHolder(site, Role.SITE).also { addSiteView(it) }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = goBack()
        })

        // load the site you'll most likely open first, the others a moment later
        val last = Site.fromKey(getSharedPreferences("socials", MODE_PRIVATE).getString("lastSite", null)) ?: Site.INSTAGRAM
        main.postDelayed({ loadIfNeeded(last) }, 300)
        main.postDelayed({ Site.entries.forEach { loadIfNeeded(it) } }, 2500)
        Thread { if (filters.refresh()) main.post { reinstallScripts() } }.start()

        Extras.install(this)
        handleIntent(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("launch", launchId)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    override fun onPause() {
        super.onPause()
        CookieManager.getInstance().flush()
        Extras.appPausing(this)
    }

    override fun onResume() {
        super.onResume()
        Extras.appResumed(this)
    }

    override fun onDestroy() {
        for (h in holders.values) h.web.destroy()
        Extras.destroy(this)
        super.onDestroy()
    }

    // MARK: - Web views

    fun addSiteView(h: Holder) {
        if (h.refresh.parent != null) return
        h.refresh.visibility = View.INVISIBLE
        webArea.addView(h.refresh, 0, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    /** Extra values for the page script. */
    fun extras(sheet: Boolean = false, share: Boolean = false): String =
        "{\"insetBottom\": 0, \"sheet\": $sheet, \"share\": $share, \"platform\": \"android\", \"openOver\": true, \"launch\": \"$launchId\"}"

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    fun makeHolder(site: Site, role: Role, share: Boolean = false): Holder {
        val web = WebView(this)
        val refresh = SwipeRefreshLayout(this)
        refresh.addView(web, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        val h = Holder(site, role, web, refresh)
        h.share = share
        refresh.isEnabled = role == Role.SITE
        refresh.setOnRefreshListener {
            refreshPage(h)
            main.postDelayed({ refresh.isRefreshing = false }, 800)
        }

        val s = web.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.mediaPlaybackRequiresUserGesture = false
        s.setSupportZoom(false)
        s.builtInZoomControls = false
        s.displayZoomControls = false
        s.javaScriptCanOpenWindowsAutomatically = true
        s.setSupportMultipleWindows(false)
        s.useWideViewPort = true
        s.loadWithOverviewMode = false
        s.userAgentString = chromeUserAgent(s.userAgentString ?: "")
        // no "X-Requested-With: com.yali.socialsdetox" header: Google's sign-in refuses app web views
        if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
            runCatching { WebSettingsCompat.setRequestedWithHeaderOriginAllowList(s, emptySet()) }
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true)
        web.isVerticalScrollBarEnabled = false
        web.isHorizontalScrollBarEnabled = false
        web.setBackgroundColor(backgroundColor)
        web.addJavascriptInterface(Bridge(h), "__detoxBridge")
        installScript(h)
        web.webViewClient = Client(h)
        web.webChromeClient = Chrome(h)
        return h
    }

    /** The phone's Chrome, not an app's web view (so the sites and Google's sign-in treat it like the browser). */
    private fun chromeUserAgent(ua: String): String = ua
        .replace("; wv)", ")")
        .replace(Regex(" Version/[0-9.]+"), "")
        .replace(Regex(" Build/[^;)]+"), "")

    private fun installScript(h: Holder) {
        val script = filters.pageScript(h.site, prefs.json(), extras(sheet = h.role == Role.SHEET, share = h.share), mini = h.role == Role.MINI)
        h.script?.remove()
        h.script = null
        if (documentStart) {
            h.script = runCatching { WebViewCompat.addDocumentStartJavaScript(h.web, script, h.site.origins) }.getOrNull()
        }
    }

    /** New filters or settings: every page gets them now and on its next load. */
    fun reinstallScripts() {
        val rules = filters.pageRules()
        val p = prefs.json()
        for (h in allHolders()) {
            installScript(h)
            if (h.role != Role.MINI) run(h.web, "window.__detox && window.__detox.update && window.__detox.update($rules, $p);")
            else run(h.web, "window.__detox && window.__detox.setPrefs && window.__detox.setPrefs($p);")
        }
    }

    fun allHolders(): List<Holder> = holders.values.toList() + Extras.extraHolders(this)

    fun run(web: WebView?, js: String) {
        web?.evaluateJavascript("$js 0;", null)
    }

    /** Runs a script and hands back its result as plain text. */
    fun evaluate(web: WebView?, js: String, done: (String) -> Unit) {
        if (web == null) { done(""); return }
        web.evaluateJavascript(js) { raw ->
            val text = when {
                raw == null || raw == "null" -> ""
                raw.startsWith("\"") -> runCatching { JSONArray("[$raw]").getString(0) }.getOrDefault(raw)
                else -> raw
            }
            done(text)
        }
    }

    fun updatePrefs(new: Prefs) {
        if (new == prefs) return
        prefs = new
        new.save(this)
        reinstallScripts()
    }

    fun note(event: String) {
        val time = java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US).format(java.util.Date())
        notes.add("$time $event")
        if (notes.size > 40) notes.removeAt(0)
    }

    fun notesText(): String = notes.joinToString("\n")

    // MARK: - Switching

    fun show(site: Site) {
        val previous = activeSite
        activeSite = site
        getSharedPreferences("socials", MODE_PRIVATE).edit().putString("lastSite", site.key).apply()
        loadIfNeeded(site)
        for ((other, h) in holders) {
            if (other == site) {
                h.refresh.visibility = View.VISIBLE
                h.web.onResume()
            } else if (h.refresh.visibility == View.VISIBLE || other == previous) {
                // another site's video pauses; YouTube's plays on with "keep the sound playing"
                val keep = if (other == Site.YOUTUBE && prefs.pip) "true" else "false"
                run(h.web, "window.__detox && window.__detox.leave($keep);")
                h.refresh.visibility = View.INVISIBLE
                if (other != Site.YOUTUBE) h.web.onPause()
            }
        }
        run(holders[site]?.web, "window.__detox && window.__detox.cameBack && window.__detox.cameBack();")
        chooser.visibility = View.GONE
        applyEdges(site)
        Extras.siteShown(this, site, previous)
    }

    fun showChooser() {
        val current = activeSite
        chooser.visibility = View.VISIBLE
        chooser.bringToFront()
        topStrip.setBackgroundColor(backgroundColor)
        bottomStrip.setBackgroundColor(backgroundColor)
        setStatusIcons(backgroundColor)
        Extras.chooserShown(this, current)
    }

    val chooserShowing: Boolean get() = chooser.visibility == View.VISIBLE

    private fun loadIfNeeded(site: Site) {
        if (!loaded.add(site)) return
        holders[site]?.web?.loadUrl(site.homeUrl)
    }

    fun goHome(site: Site) {
        loaded.add(site)
        if (site == Site.YOUTUBE) MiniPlayer.releaseUnder(this)   // a fresh home page, not the one underneath
        holders[site]?.web?.loadUrl(site.homeUrl)
    }

    fun reload(site: Site) {
        loaded.add(site)
        holders[site]?.let { refreshPage(it) }
    }

    private fun refreshPage(h: Holder) {
        val url = h.web.url
        if (url == null || url.startsWith("about:")) h.web.loadUrl(h.site.homeUrl) else h.web.reload()
    }

    /** Opens a link in the site it belongs to and switches to it. */
    fun open(url: String, site: Site) {
        val isNew = loaded.add(site)
        // a YouTube video: over the page you're on there, as if you had tapped it on it
        val over = site == Site.YOUTUBE && !isNew && MiniPlayer.canOpenOver(this, url)
        if (!over) holders[site]?.web?.loadUrl(url)
        show(site)
        if (over) MiniPlayer.openVideo(this, url)
    }

    private fun openOutside(url: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (e: ActivityNotFoundException) { /* nothing can open it */ }
    }

    /** A link that isn't for this view: another site in the app, or the browser. */
    fun route(url: Uri) {
        val host = url.host ?: ""
        val other = Site.owner(host)
        if (other != null) open(url.toString(), other) else openOutside(url)
    }

    private fun goBack() {
        if (fullscreenView != null) { fullscreenCallback?.onCustomViewHidden(); hideFullscreen(); return }
        if (Extras.back(this)) return
        if (chooserShowing) { moveTaskToBack(true); return }
        val h = activeSite?.let { holders[it] } ?: run { showChooser(); return }
        if (h.web.canGoBack()) h.web.goBack() else showChooser()
    }

    // MARK: - Links handed to the app

    private fun handleIntent(intent: Intent?) {
        intent ?: return
        if (intent.action == MessageAlerts.OPEN) { MessageAlerts.open(this, intent); return }
        // socials://diagnostics: the diagnostics into the log (for checking the app on an emulator over adb)
        if (intent.action == Intent.ACTION_VIEW && intent.data?.scheme == "socials" && intent.data?.host == "diagnostics") {
            main.postDelayed({
                SettingsDialog.diagnostics(this) { report ->
                    report.chunked(3000).forEachIndexed { i, part -> android.util.Log.i("SocialsDiag", "[$i] $part") }
                    android.util.Log.i("SocialsDiag", "[end]")
                }
            }, 500)
            return
        }
        val link: String? = when (intent.action) {
            Intent.ACTION_VIEW -> intent.data?.let { target(it) }
            Intent.ACTION_SEND -> intent.getStringExtra(Intent.EXTRA_TEXT)?.let { text ->
                Regex("https?://\\S+").find(text)?.value?.trimEnd('.', ',', ')', '"', '\'')
            }
            else -> null
        }
        link ?: return
        val uri = Uri.parse(link)
        val site = Site.owner(uri.host ?: "") ?: return
        main.post { open(link, site) }
    }

    /** socials://open?url=…, socials://instagram.com/…, or a plain https link. */
    private fun target(incoming: Uri): String? {
        val scheme = incoming.scheme?.lowercase() ?: return null
        if (scheme == "http" || scheme == "https") return incoming.toString()
        if (scheme != "socials") return null
        incoming.getQueryParameter("url")?.trim()?.let { if (it.startsWith("http")) return it }
        var rest = incoming.toString().removePrefix("socials:").trimStart('/')
        if (!rest.lowercase().startsWith("http")) rest = "https://$rest"
        return rest
    }

    // MARK: - Messages from the pages

    inner class Bridge(private val h: Holder) {
        @JavascriptInterface
        fun postMessage(text: String) {
            main.post { handleMessage(h, text) }
        }
    }

    private fun handleMessage(h: Holder, text: String) {
        if (text == "\"tab\"") {
            h.web.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
            return
        }
        val body = runCatching { JSONObject(text) }.getOrNull() ?: return
        val type = body.optString("type")
        if (Extras.message(this, h, type, body)) return
        if (h.role != Role.SITE || holders[h.site] !== h) return
        val site = h.site
        when (type) {
            "edges" -> {
                edges[site] = Pair(cssColor(body.optString("top")), cssColor(body.optString("bottom")))
                if (site == activeSite && !chooserShowing) applyEdges(site)
            }
            "page" -> {
                h.page = body.optString("page")
                val watch = site == Site.YOUTUBE && h.page == "watch"
                val viewer = site != Site.YOUTUBE && h.page == "stories"
                h.refresh.isEnabled = !(watch || viewer)
            }
            // YouTube's own autoplay switch, tapped in its player: Settings follows
            "setPref" -> if (site == Site.YOUTUBE && body.optString("name") == "autoplayNext") {
                updatePrefs(prefs.copy(autoplayNext = body.optBoolean("on")))
            }
            "haptic" -> h.web.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
            // two fingers on a photo (zooming it): no pull to refresh meanwhile
            "holdScroll" -> h.refresh.isEnabled = !body.optBoolean("on") && h.page != "stories"
            "unread" -> if (site == Site.INSTAGRAM) {
                val count = maxOf(0, body.optInt("count", 0))
                MessageAlerts.unread(this, unread[site], count)
                unread[site] = count
                chooser.setUnread(site, count)
            }
        }
    }

    // MARK: - The bars' colours (the page's own top and bottom colours)

    private fun applyEdges(site: Site) {
        val (top, bottom) = edges[site] ?: Pair(null, null)
        val t = top ?: backgroundColor
        topStrip.setBackgroundColor(t)
        bottomStrip.setBackgroundColor(bottom ?: t)
        setStatusIcons(t, bottom ?: t)
        holders[site]?.web?.setBackgroundColor(bottom ?: backgroundColor)
    }

    private fun setStatusIcons(top: Int, bottom: Int = top) {
        val c = WindowInsetsControllerCompat(window, window.decorView)
        c.isAppearanceLightStatusBars = luminance(top) > 0.5
        c.isAppearanceLightNavigationBars = luminance(bottom) > 0.5
    }

    private fun luminance(c: Int): Double =
        (0.299 * Color.red(c) + 0.587 * Color.green(c) + 0.114 * Color.blue(c)) / 255.0

    /** rgb(…), rgba(…) or #hex; null for transparent or unknown. */
    private fun cssColor(css: String): Int? {
        val s = css.trim().lowercase()
        if (s.isEmpty() || s == "transparent") return null
        if (s.startsWith("#")) return runCatching { Color.parseColor(if (s.length == 4) "#" + s.drop(1).map { "$it$it" }.joinToString("") else s) }.getOrNull()
        val m = Regex("rgba?\\(([^)]*)\\)").find(s) ?: return null
        val parts = m.groupValues[1].split(',', ' ', '/').filter { it.isNotBlank() }
        if (parts.size < 3) return null
        val r = parts[0].toFloatOrNull() ?: return null
        val g = parts[1].toFloatOrNull() ?: return null
        val b = parts[2].toFloatOrNull() ?: return null
        val a = parts.getOrNull(3)?.let { if (it.endsWith("%")) it.dropLast(1).toFloatOrNull()?.div(100f) else it.toFloatOrNull() } ?: 1f
        if (a < 0.5f) return null
        return Color.rgb(r.toInt().coerceIn(0, 255), g.toInt().coerceIn(0, 255), b.toInt().coerceIn(0, 255))
    }

    private fun onInsetsChanged() {
        Extras.layoutChanged(this)
    }

    // MARK: - Fullscreen video

    private fun showFullscreen(view: View, callback: WebChromeClient.CustomViewCallback) {
        if (fullscreenView != null) { callback.onCustomViewHidden(); return }
        fullscreenView = view
        fullscreenCallback = callback
        view.setBackgroundColor(Color.BLACK)
        root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        val c = WindowCompat.getInsetsController(window, window.decorView)
        c.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        c.hide(WindowInsetsCompat.Type.systemBars())
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR
    }

    private fun hideFullscreen() {
        val view = fullscreenView ?: return
        root.removeView(view)
        fullscreenView = null
        fullscreenCallback = null
        WindowCompat.getInsetsController(window, window.decorView).show(WindowInsetsCompat.Type.systemBars())
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
    }

    // MARK: - Navigation

    private fun allowNativeRedirect(url: String): Boolean {
        val now = System.currentTimeMillis()
        val last = lastNativeRedirect
        lastNativeRedirect = Pair(url, now)
        return !(last != null && last.first == url && now - last.second < 5000)
    }

    inner class Client(private val h: Holder) : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val url = request.url
            val scheme = url.scheme?.lowercase() ?: ""
            if (scheme in listOf("about", "blob", "data", "javascript")) return false
            // never hand off to the real apps (instagram://, vnd.youtube:, fb://, intent://…)
            if (scheme != "http" && scheme != "https") return true
            val host = url.host?.lowercase() ?: ""
            when (h.role) {
                Role.MINI -> return !h.site.allows(host)
                Role.SHEET -> {
                    if (Site.INSTAGRAM.allows(host)) return false
                    main.post { Extras.sheetLeft(this@MainActivity); route(url) }
                    return true
                }
                Role.SITE -> {}
            }
            if (h.site.allows(host)) {
                if (Site.owner(host) == h.site) {
                    val target = filters.redirect(url, h.site, prefs)
                    if (target != null && allowNativeRedirect(target)) {
                        view.loadUrl(target)
                        return true
                    }
                }
                return false
            }
            main.post { route(url) }
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            if (request.isForMainFrame || !prefs.blockAds) return null
            val host = request.url.host ?: return null
            return if (ads.blocks(host, h.site)) ads.emptyResponse() else null
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            if (!documentStart && url != null && Site.owner(Uri.parse(url).host ?: "") == h.site) {
                // older WebViews: as early as they allow (the engine may miss the first moments)
                view.evaluateJavascript(filters.pageScript(h.site, prefs.json(),
                    extras(sheet = h.role == Role.SHEET, share = h.share), mini = h.role == Role.MINI), null)
            }
        }

        override fun onPageFinished(view: WebView, url: String?) {
            Extras.pageFinished(this@MainActivity, h)
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            main.post { replaceDeadView(h) }
            return true
        }
    }

    /** A page's process ended (memory, a crash): a fresh view in its place, at home. */
    private fun replaceDeadView(h: Holder) {
        note("${h.site.title} page process ended (${h.role})")
        if (h.role != Role.SITE || h === MiniPlayer.holder || MiniPlayer.isUnder(h)) { Extras.viewDied(this, h); return }
        if (holders[h.site] !== h) return
        if (h.page == "watch" && MiniPlayer.under.isNotEmpty()) { MiniPlayer.closeVideo(this); return }
        val wasShown = h.refresh.visibility == View.VISIBLE
        webArea.removeView(h.refresh)
        runCatching { h.web.destroy() }
        val fresh = makeHolder(h.site, Role.SITE)
        holders[h.site] = fresh
        addSiteView(fresh)
        fresh.refresh.visibility = if (wasShown) View.VISIBLE else View.INVISIBLE
        fresh.web.loadUrl(h.site.homeUrl)
    }

    inner class Chrome(private val h: Holder) : WebChromeClient() {
        override fun onShowCustomView(view: View, callback: CustomViewCallback) = showFullscreen(view, callback)
        override fun onHideCustomView() = hideFullscreen()

        override fun onShowFileChooser(webView: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            filePathCallback?.onReceiveValue(null)
            filePathCallback = callback
            return try {
                fileChooser.launch(params.createIntent())
                true
            } catch (e: Exception) {
                filePathCallback = null
                false
            }
        }

        override fun onPermissionRequest(request: PermissionRequest) = request.deny()

        // no grey play button on videos before they load
        override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)
    }
}
