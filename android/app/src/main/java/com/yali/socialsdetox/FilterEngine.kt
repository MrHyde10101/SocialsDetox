package com.yali.socialsdetox

import android.content.Context
import android.net.Uri
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.regex.Pattern

/**
 * Loads the filter rules (downloaded copy, or the one built into the app) and builds the page
 * script. Rules are data only; the engine is detox.js, shared with the iPhone app.
 */
class FilterEngine(private val context: Context) {
    companion object {
        const val REMOTE_URL = "https://raw.githubusercontent.com/MrHyde10101/SocialsDetox/main/filters/filters.json"

        /** Site-level filter features the Android app doesn't support (yet): left out of what the page gets. */
        val UNSUPPORTED = listOf("audioSession", "health")

        private const val LAST_GOOD = "filtersChecked"

        fun version(text: String): Int? = try {
            val o = JSONObject(text)
            if (o.optJSONObject("instagram") == null || o.optJSONObject("youtube") == null) null
            else if (o.has("version")) o.getInt("version") else null
        } catch (e: Exception) {
            null
        }
    }

    private class Redirect(
        val regex: Pattern,
        val to: String,
        val unlessPref: String?,
        val ifPref: String?,
        val exceptQuery: Pattern?
    )

    var rulesJSON = "{}"; private set
    var version = 0; private set
    var source = "none"; private set
    private val store = context.getSharedPreferences("socials", Context.MODE_PRIVATE)
    /** When the filters on GitHub were last really seen (0: never), and why the latest check failed (null: it didn't). */
    val checked: Long get() = store.getLong(LAST_GOOD, 0L)
    @Volatile var problem: String? = null; private set
    /** detox.js, with its one call to the iPhone's message handler pointed at the Android bridge. */
    val engineJS: String = androidEngine(readAsset("detox.js") ?: "")
    private val redirectCache = HashMap<Site, List<Redirect>>()
    private val cacheFile = File(context.filesDir, "filters.json")

    init {
        val bundled = readAsset("filters.json")
        val cached = if (cacheFile.exists()) runCatching { cacheFile.readText() }.getOrNull() else null
        val bundledVersion = bundled?.let { version(it) } ?: -1
        val cachedVersion = cached?.let { version(it) } ?: -1
        if (cached != null && cachedVersion > bundledVersion) apply(cached, "downloaded")
        else if (bundled != null && bundledVersion >= 0) apply(bundled, "built-in")
    }

    private fun androidEngine(js: String): String {
        val ios = "window.webkit.messageHandlers.detox.postMessage(msg);"
        val android = "window.__detoxBridge.postMessage(JSON.stringify(msg));"
        if (js.contains(ios)) return js.replace(ios, android)
        // the engine's post() changed: give it a stand-in for WebKit's handler instead
        return "(function(){var b=window.__detoxBridge;if(!b||window.webkit)return;" +
            "window.webkit={messageHandlers:{detox:{postMessage:function(m){b.postMessage(JSON.stringify(m));}}}};})();\n" + js
    }

    private fun readAsset(name: String): String? =
        runCatching { context.assets.open(name).bufferedReader().use { it.readText() } }.getOrNull()

    @Synchronized
    private fun apply(text: String, source: String) {
        val v = version(text) ?: return
        rulesJSON = text
        version = v
        this.source = source
        redirectCache.clear()
    }

    /**
     * Downloads the latest rules (call off the main thread). Returns true when newer rules were
     * installed; [problem] says why when they couldn't be had (that used to look like "nothing new").
     */
    fun refresh(): Boolean {
        problem = null
        return try {
            val conn = URL(REMOTE_URL).openConnection() as HttpURLConnection
            conn.connectTimeout = 15000
            conn.readTimeout = 15000
            conn.useCaches = false
            conn.setRequestProperty("Cache-Control", "no-cache")
            if (conn.responseCode != 200) { problem = "GitHub answered ${conn.responseCode}"; return false }
            val text = conn.inputStream.bufferedReader().use { it.readText() }
            val v = version(text)
            if (v == null) { problem = "the filters on GitHub can't be read"; return false }
            store.edit().putLong(LAST_GOOD, System.currentTimeMillis()).apply()
            if (v <= version) return false
            cacheFile.writeText(text)
            apply(text, "downloaded")
            true
        } catch (e: Exception) {
            problem = "GitHub can't be reached"
            false
        }
    }

    /** The rules as the page gets them: features the Android app can't do yet left out. */
    fun pageRules(): String = try {
        val o = JSONObject(rulesJSON)
        for (site in Site.entries) {
            val s = o.optJSONObject(site.key) ?: continue
            for (key in UNSUPPORTED) s.remove(key)
        }
        o.toString()
    } catch (e: Exception) {
        rulesJSON
    }

    /** The script injected at document start: config + engine, main frame only (like the iPhone app's). */
    fun pageScript(site: Site, prefsJSON: String, extraJSON: String, mini: Boolean = false): String {
        val config = "window.__detoxConfig = Object.assign({site: \"${site.key}\", rules: ${pageRules()}, " +
            "prefs: $prefsJSON, mini: $mini}, $extraJSON);"
        return "if (window === window.top) {\n$config\n$engineJS\n}"
    }

    // Native redirects (full page loads, e.g. a Shorts link opened from elsewhere)

    @Synchronized
    private fun redirects(site: Site): List<Redirect> {
        redirectCache[site]?.let { return it }
        val out = ArrayList<Redirect>()
        try {
            val items = JSONObject(rulesJSON).optJSONObject(site.key)?.optJSONArray("redirects")
            if (items != null) {
                for (i in 0 until items.length()) {
                    val item = items.optJSONObject(i) ?: continue
                    val match = item.optString("match", "")
                    val to = item.optString("to", "")
                    if (match.isEmpty() || to.isEmpty()) continue
                    val regex = runCatching { Pattern.compile(match) }.getOrNull() ?: continue
                    out.add(
                        Redirect(
                            regex, to,
                            item.optString("unlessPref", "").ifEmpty { null },
                            item.optString("ifPref", "").ifEmpty { null },
                            item.optString("exceptQuery", "").ifEmpty { null }?.let { runCatching { Pattern.compile(it) }.getOrNull() }
                        )
                    )
                }
            }
        } catch (e: Exception) { /* bad rules: no redirects */ }
        redirectCache[site] = out
        return out
    }

    fun redirect(url: Uri, site: Site, prefs: Prefs): String? {
        val path = url.encodedPath.let { if (it.isNullOrEmpty()) "/" else it }
        val query = url.encodedQuery?.let { "?$it" } ?: ""
        val current = path + query
        for (rule in redirects(site)) {
            if (rule.unlessPref != null && prefs.bool(rule.unlessPref)) continue
            if (rule.ifPref != null && !prefs.bool(rule.ifPref)) continue
            val m = rule.regex.matcher(path)
            if (!m.find()) continue
            if (rule.exceptQuery != null && rule.exceptQuery.matcher(query).find()) continue
            var to = rule.to
            for (i in minOf(m.groupCount(), 9) downTo 1) {
                to = to.replace("\$" + i, m.group(i) ?: "")
            }
            if (to == path || to == current) continue
            return runCatching { URL(URL(url.toString()), to).toString() }.getOrNull()
        }
        return null
    }
}
