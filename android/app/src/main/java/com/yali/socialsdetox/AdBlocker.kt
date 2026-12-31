package com.yali.socialsdetox

import android.content.Context
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream

/**
 * Ad and tracker blocking by host: the domain rules of EasyList + EasyPrivacy (CI writes them to
 * assets/adhosts.txt). Android's WebView has no content blocker like WebKit's, so this is the
 * host-level part of what the iPhone app blocks; the sites' own ads (Sponsored posts, YouTube's
 * video ads) are handled by detox.js on both.
 */
class AdBlocker(context: Context) {
    @Volatile private var hosts: Set<String> = emptySet()
    val count: Int get() = hosts.size
    /** The day the list was made ("2026-12-31"), from its first line; empty when not said. */
    @Volatile var made = ""; private set

    init {
        Thread {
            val set = HashSet<String>(100_000)
            runCatching {
                context.assets.open("adhosts.txt").bufferedReader().useLines { lines ->
                    lines.forEach { line ->
                        val h = line.trim()
                        if (h.startsWith("# made ")) made = h.removePrefix("# made ").trim()
                        else if (h.isNotEmpty() && !h.startsWith("#")) set.add(h)
                    }
                }
            }
            hosts = set
        }.start()
    }

    /** A host on the list (or a subdomain of one), unless it's one of the site's own. */
    fun blocks(host: String, site: Site): Boolean {
        val list = hosts
        if (list.isEmpty()) return false
        val h = host.lowercase()
        if (site.allows(h)) return false
        var name = h
        while (true) {
            if (list.contains(name)) return true
            val dot = name.indexOf('.')
            if (dot < 0 || dot == name.length - 1) return false
            name = name.substring(dot + 1)
            if (name.indexOf('.') < 0) return false   // never a bare top-level domain
        }
    }

    fun emptyResponse(): WebResourceResponse =
        WebResourceResponse("text/plain", "utf-8", 204, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
}
