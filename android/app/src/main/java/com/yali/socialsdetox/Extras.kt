package com.yali.socialsdetox

import android.view.View
import org.json.JSONObject

/**
 * The extras on top of the basic app (comments/share sheet, YouTube mini player, comment
 * translation, dock, sound in the background). Each hook returns quickly when its feature is idle.
 */
object Extras {
    fun extraHolders(a: MainActivity): List<MainActivity.Holder> = emptyList()
    fun message(a: MainActivity, h: MainActivity.Holder, type: String, body: JSONObject): Boolean = false
    fun back(a: MainActivity): Boolean = false
    fun siteShown(a: MainActivity, site: Site, previous: Site?) {}
    fun chooserShown(a: MainActivity, current: Site?) {}
    fun sheetLeft(a: MainActivity) {}
    fun viewDied(a: MainActivity, h: MainActivity.Holder) {}
    fun layoutChanged(a: MainActivity) {}
    fun appPausing(a: MainActivity) {
        for ((site, h) in a.holders) {
            if (site != Site.YOUTUBE) h.web.onPause()
        }
        val yt = a.holders[Site.YOUTUBE] ?: return
        a.run(yt.web, "window.__detox && window.__detox.backgrounding && window.__detox.backgrounding();")
        if (a.prefs.pip) a.run(yt.web, "window.__detox && window.__detox.enteredBackground && window.__detox.enteredBackground();")
        else yt.web.onPause()
    }
    fun appResumed(a: MainActivity) {
        val site = a.activeSite
        for ((s, h) in a.holders) {
            if (s == site || s == Site.YOUTUBE) h.web.onResume()
        }
        a.run(a.holders[Site.YOUTUBE]?.web, "window.__detox && window.__detox.foregrounded && window.__detox.foregrounded();")
        if (site != null && !a.chooserShowing) a.holders[site]?.refresh?.visibility = View.VISIBLE
    }
    fun destroy(a: MainActivity) {}
    fun diagnostics(a: MainActivity): List<String> = emptyList()
}
