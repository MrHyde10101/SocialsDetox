package com.yali.socialsdetox

import android.graphics.Color

/** The three apps (same as the iPhone app's Site.swift). */
enum class Site(val key: String, val title: String, val homeUrl: String, val icon: Int, val gradient: IntArray) {
    INSTAGRAM(
        "instagram", "Instagram", "https://www.instagram.com/", R.drawable.ic_camera,
        intArrayOf(Color.rgb(120, 54, 191), Color.rgb(219, 46, 120), Color.rgb(250, 140, 56))
    ),
    YOUTUBE(
        "youtube", "YouTube", "https://m.youtube.com/", R.drawable.ic_play,
        intArrayOf(Color.rgb(179, 10, 15), Color.rgb(240, 43, 36))
    ),
    FACEBOOK(
        "facebook", "Facebook", "https://m.facebook.com/", R.drawable.ic_people,
        intArrayOf(Color.rgb(8, 92, 224), Color.rgb(41, 135, 250))
    );

    /** Origins detox.js is injected into (main frame only; the script checks that itself). */
    val origins: Set<String>
        get() = when (this) {
            INSTAGRAM -> setOf("https://instagram.com", "https://*.instagram.com")
            YOUTUBE -> setOf("https://youtube.com", "https://*.youtube.com")
            FACEBOOK -> setOf("https://facebook.com", "https://*.facebook.com")
        }

    /** Hosts allowed to load inside this site's view (the site itself plus sign-in flows and CDNs). */
    fun allows(host: String): Boolean {
        val h = host.lowercase()
        if (owner(h) == this) return true
        return when (this) {
            INSTAGRAM -> matches(h, listOf("facebook.com", "fb.com", "facebook.net", "fbcdn.net", "meta.com"))
            YOUTUBE -> Regex("(^|\\.)google\\.[a-z.]+$").containsMatchIn(h) ||
                matches(h, listOf("gstatic.com", "googleusercontent.com", "ytimg.com", "googlevideo.com", "googleapis.com"))
            FACEBOOK -> matches(h, listOf("fbcdn.net", "facebook.net", "fbsbx.com", "meta.com"))
        }
    }

    companion object {
        fun fromKey(key: String?): Site? = entries.firstOrNull { it.key == key }

        /** Which site a host belongs to, if any. */
        fun owner(host: String): Site? {
            val h = host.lowercase()
            if (matches(h, listOf("instagram.com", "cdninstagram.com"))) return INSTAGRAM
            if (matches(h, listOf("youtube.com", "youtu.be", "youtube-nocookie.com"))) return YOUTUBE
            if (matches(h, listOf("facebook.com", "fb.com", "fb.watch", "messenger.com"))) return FACEBOOK
            return null
        }

        fun matches(host: String, domains: List<String>): Boolean =
            domains.any { host == it || host.endsWith(".$it") }
    }
}
