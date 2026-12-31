package com.yali.socialsdetox

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Typeface
import android.os.Build
import android.text.format.DateUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.widget.SwitchCompat
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewCompat

/** Settings: the same switches as the iPhone app, plus filter updates and diagnostics (names only, no explanations). */
object SettingsDialog {
    private val limits = intArrayOf(0, 20, 50, 100)
    private fun limitName(n: Int) = if (n == 0) "No limit" else "$n posts"

    fun show(a: MainActivity) {
        val dp = { v: Float -> TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, a.resources.displayMetrics).toInt() }
        val list = LinearLayout(a).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20f), dp(8f), dp(20f), dp(8f))
        }
        val secondary = ContextCompat.getColor(a, R.color.text_secondary)

        fun section(title: String) {
            list.addView(TextView(a).apply {
                text = title
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
                typeface = Typeface.DEFAULT_BOLD
                setTextColor(secondary)
                setPadding(0, dp(16f), 0, dp(4f))
            })
        }

        fun toggle(title: String, value: Boolean, change: (Prefs, Boolean) -> Prefs) {
            list.addView(SwitchCompat(a).apply {
                text = title
                isChecked = value
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
                minHeight = dp(48f)
                setOnCheckedChangeListener { _, on -> a.updatePrefs(change(a.prefs, on)) }
            })
        }

        fun picker(title: String, get: (Prefs) -> Int, change: (Prefs, Int) -> Prefs) {
            val row = TextView(a).apply {
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
                minHeight = dp(48f)
                gravity = Gravity.CENTER_VERTICAL
            }
            fun label(n: Int) { row.text = "$title: ${limitName(n)}" }
            label(get(a.prefs))
            row.setOnClickListener {
                val current = limits.indexOf(get(a.prefs)).coerceAtLeast(0)
                AlertDialog.Builder(a)
                    .setTitle(title)
                    .setSingleChoiceItems(limits.map { limitName(it) }.toTypedArray(), current) { d, which ->
                        a.updatePrefs(change(a.prefs, limits[which]))
                        label(limits[which])
                        d.dismiss()
                    }
                    .show()
            }
            list.addView(row)
        }

        fun button(title: String, action: (Button) -> Unit): Button {
            val b = Button(a).apply {
                text = title
                isAllCaps = false
                setOnClickListener { action(this) }
            }
            list.addView(b, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(4f) })
            return b
        }

        val p = a.prefs
        section("Instagram")
        toggle("Home: only people I follow", p.followingOnly) { x, on -> x.copy(followingOnly = on) }
        picker("Home: at most", { it.feedMax }) { x, n -> x.copy(feedMax = n) }
        toggle("Reels from people I follow", p.followedReels) { x, on -> x.copy(followedReels = on) }
        toggle("Explore grid", p.exploreGrid) { x, on -> x.copy(exploreGrid = on) }
        // what's in the way of message notifications, if something is
        val alertsNote = TextView(a).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setTextColor(secondary)
            visibility = View.GONE
        }
        list.addView(SwitchCompat(a).apply {
            text = "Message notifications"
            isChecked = p.messageAlerts
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            minHeight = dp(48f)
            setOnCheckedChangeListener { _, on ->
                if (on == a.prefs.messageAlerts) return@setOnCheckedChangeListener
                alertsNote.text = "Setting up…"
                alertsNote.visibility = View.VISIBLE
                MessageAlerts.set(a, on) { problem ->
                    alertsNote.text = problem ?: ""
                    alertsNote.visibility = if (problem == null) View.GONE else View.VISIBLE
                    isChecked = a.prefs.messageAlerts
                }
            }
        })
        list.addView(alertsNote)
        section("YouTube")
        toggle("Autoplay next video", p.autoplayNext) { x, on -> x.copy(autoplayNext = on) }
        toggle("Shorts from my subscriptions", p.subscriptionShorts) { x, on -> x.copy(subscriptionShorts = on) }
        toggle("Keep the sound playing when I leave the app", p.pip) { x, on -> x.copy(pip = on) }
        section("Facebook")
        picker("Home: at most", { it.fbFeedMax }) { x, n -> x.copy(fbFeedMax = n) }
        section("All apps")
        toggle("Block ads", p.blockAds) { x, on -> x.copy(blockAds = on) }
        section("Filters")
        val status = TextView(a).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setTextColor(secondary)
            text = filterStatus(a)
        }
        button("Check for filter updates") { b ->
            b.isEnabled = false
            status.text = "Checking…"
            Thread {
                val updated = a.filters.refresh()
                a.main.post {
                    if (updated) a.reinstallScripts()
                    status.text = when {
                        updated -> "Updated to filters v${a.filters.version}"
                        a.filters.problem != null -> "Couldn't check: ${a.filters.problem}. Still on filters v${a.filters.version}."
                        else -> "Filters are up to date (v${a.filters.version})"
                    }
                    b.isEnabled = true
                }
            }.start()
        }
        list.addView(status)
        section("Diagnostics")
        button("Share diagnostics") { b ->
            b.isEnabled = false
            diagnostics(a) { report ->
                b.isEnabled = true
                val clip = a.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                clip.setPrimaryClip(ClipData.newPlainText("Socials diagnostics", report))
                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, report)
                runCatching { a.startActivity(Intent.createChooser(send, "Share diagnostics")) }
            }
        }
        list.addView(TextView(a).apply {
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTextColor(secondary)
            setPadding(0, dp(12f), 0, 0)
            text = "Socials ${versionName(a)}"
            textAlignment = View.TEXT_ALIGNMENT_CENTER
        })

        val scroll = ScrollView(a).apply { addView(list) }
        AlertDialog.Builder(a)
            .setTitle("Settings")
            .setView(scroll)
            .setPositiveButton("Done", null)
            .show()
    }

    /** Two lines: the filters' version and when they were last checked, and the ad list's day. */
    private fun filterStatus(a: MainActivity): String {
        val f = a.filters
        val checked = when {
            f.problem != null -> "check failed: ${f.problem}"
            f.checked == 0L -> "not checked yet"
            else -> "checked " + DateUtils.getRelativeTimeSpanString(f.checked, System.currentTimeMillis(), DateUtils.MINUTE_IN_MILLIS)
        }
        val ads = if (a.ads.count == 0) "missing" else "from " + a.ads.made.ifEmpty { "an older build" }
        return "Filters v${f.version}, $checked\nAd list $ads"
    }

    private fun versionName(a: MainActivity): String =
        runCatching { a.packageManager.getPackageInfo(a.packageName, 0).versionName }.getOrNull() ?: "?"

    /** A report for fixing things without the phone: the app's side and the page's own diagnose(). */
    fun diagnostics(a: MainActivity, done: (String) -> Unit) {
        val lines = ArrayList<String>()
        val webView = runCatching { WebViewCompat.getCurrentWebViewPackage(a) }.getOrNull()
        lines.add("Socials diagnostics, Android app ${versionName(a)}, Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT}), ${Build.MANUFACTURER} ${Build.MODEL}")
        lines.add("time: ${java.util.Date()}")
        lines.add("web view: ${webView?.packageName ?: "?"} ${webView?.versionName ?: "?"}, document-start scripts: ${androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.DOCUMENT_START_SCRIPT)}")
        val dm = a.resources.displayMetrics
        val night = (a.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
        lines.add("screen: ${dm.widthPixels}x${dm.heightPixels} px, density ${dm.density}, ${if (night) "dark" else "light"} mode")
        lines.add("settings: ${a.prefs.json()}")
        lines.add("filters: v${a.filters.version} (${a.filters.source}), checked ${if (a.filters.checked == 0L) "never" else java.util.Date(a.filters.checked).toString()}, problem: ${a.filters.problem ?: "none"}, ad hosts: ${a.ads.count} (made ${a.ads.made.ifEmpty { "?" }})")
        val current = a.activeSite
        lines.add("showing: ${if (a.chooserShowing || current == null) "the app chooser" else current.title}")
        for ((site, h) in a.holders) lines.add("${site.title}: ${h.web.url ?: "not loaded"} (page \"${h.page}\", ${if (h.refresh.visibility == View.VISIBLE) "visible" else "hidden"})")
        lines.addAll(Extras.diagnostics(a))
        lines.add("")
        lines.add("==== App log (latest)")
        lines.add(a.notesText())

        val targets = ArrayList<Pair<String, MainActivity.Holder>>()
        if (current != null) a.holders[current]?.let { targets.add(Pair("${current.title} page", it)) }
        for (h in Extras.extraHolders(a)) targets.add(Pair("${h.site.title} ${h.role.name.lowercase()} page", h))
        val js = "(function(){ try { return window.__detox && window.__detox.diagnose ? String(window.__detox.diagnose()) : 'engine not running here (' + location.pathname + ')'; } catch (e) { return 'diagnose failed: ' + e; } })()"

        fun next(i: Int) {
            if (i >= targets.size) { done(lines.joinToString("\n")); return }
            val (label, h) = targets[i]
            a.evaluate(h.web, js) { text ->
                lines.add("")
                lines.add("==== $label")
                lines.add(text)
                if (h.site == Site.YOUTUBE) {
                    a.evaluate(h.web, "window.__detox && window.__detox.videoLog ? String(window.__detox.videoLog()) : ''") { log ->
                        if (log.isNotEmpty()) { lines.add("== video log"); lines.add(log) }
                        next(i + 1)
                    }
                } else next(i + 1)
            }
        }
        next(0)
    }
}
