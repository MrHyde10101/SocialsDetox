package com.yali.socialsdetox

import android.view.View
import org.json.JSONObject

/**
 * The extras on top of the basic app: the comments/share sheet, YouTube's mini player, comment
 * translation, the dock, sound in the background, and message notifications. MainActivity calls these hooks.
 */
object Extras {
    private var soundCheck = 0

    fun install(a: MainActivity) {
        Dock.install(a)
        Dock.update(a)
    }

    fun extraHolders(a: MainActivity): List<MainActivity.Holder> =
        listOfNotNull(CommentsSheet.holder, MiniPlayer.holder) + MiniPlayer.under

    fun message(a: MainActivity, h: MainActivity.Holder, type: String, body: JSONObject): Boolean {
        if (CommentsSheet.message(a, h, type, body)) return true
        if (MiniPlayer.message(a, h, type, body)) return true
        if (Translator.message(a, h, type, body)) return true
        if (MessageAlerts.message(a, h, type, body)) return true
        if (type == "page") a.main.post { Dock.update(a) }
        return false
    }

    fun back(a: MainActivity): Boolean = Dock.back(a) || CommentsSheet.back(a) || MiniPlayer.back(a)

    fun siteShown(a: MainActivity, site: Site, previous: Site?) {
        if (site != Site.INSTAGRAM) CommentsSheet.close(a)
        MiniPlayer.siteShown(a, site, previous)
        MessageAlerts.looked(a)
        Dock.update(a)
    }

    fun chooserShown(a: MainActivity, current: Site?) {
        CommentsSheet.close(a)
        Dock.close(a)
        Dock.update(a)
    }

    fun sheetLeft(a: MainActivity) = CommentsSheet.close(a)

    fun viewDied(a: MainActivity, h: MainActivity.Holder) {
        if (h === CommentsSheet.holder) CommentsSheet.close(a) else MiniPlayer.viewDied(a, h)
    }

    fun layoutChanged(a: MainActivity) {
        a.webArea.post {
            MiniPlayer.layout(a)
            CommentsSheet.layout(a)
            Dock.update(a)
        }
    }

    fun pageFinished(a: MainActivity, h: MainActivity.Holder) {
        MiniPlayer.pageFinished(a, h)
        MessageAlerts.pageFinished(a, h)
    }

    // MARK: - Leaving the app and coming back

    fun appPausing(a: MainActivity) {
        MessageAlerts.appPausing(a)
        for ((site, h) in a.holders) {
            if (site != Site.YOUTUBE) h.web.onPause()
        }
        val videoPages = listOfNotNull(a.holders[Site.YOUTUBE], MiniPlayer.holder)
        for (h in videoPages) a.run(h.web, "window.__detox && window.__detox.backgrounding && window.__detox.backgrounding();")
        if (!a.prefs.pip) {
            for (h in videoPages) h.web.onPause()
            return
        }
        for (h in videoPages) a.run(h.web, "window.__detox && window.__detox.enteredBackground && window.__detox.enteredBackground();")
        val maybePlaying = MiniPlayer.active || a.holders[Site.YOUTUBE]?.page == "watch"
        if (!maybePlaying) {
            a.holders[Site.YOUTUBE]?.web?.onPause()
            return
        }
        // a video may be playing: keep the app alive for its sound, unless it turns out nothing plays
        SoundService.start(a)
        a.note("left the app: keeping YouTube's sound (${if (MiniPlayer.active) "mini player" else "video page"})")
        val check = ++soundCheck
        a.main.postDelayed({
            if (check != soundCheck) return@postDelayed
            isPlaying(a, videoPages) { playing ->
                if (check != soundCheck || playing) return@isPlaying
                SoundService.stop(a)
                for (h in videoPages) h.web.onPause()
                a.note("nothing playing: sound service stopped")
            }
        }, 2500)
    }

    private fun isPlaying(a: MainActivity, pages: List<MainActivity.Holder>, done: (Boolean) -> Unit) {
        fun next(i: Int) {
            if (i >= pages.size) { done(false); return }
            a.evaluate(pages[i].web, "window.__detox && window.__detox.isPlaying ? window.__detox.isPlaying() : 'no'") { r ->
                if (r == "yes") done(true) else next(i + 1)
            }
        }
        next(0)
    }

    fun appResumed(a: MainActivity) {
        soundCheck++
        SoundService.stop(a)
        val site = a.activeSite
        for ((s, h) in a.holders) {
            if (s == site || s == Site.YOUTUBE) h.web.onResume()
        }
        MiniPlayer.holder?.web?.onResume()
        for (h in listOfNotNull(a.holders[Site.YOUTUBE], MiniPlayer.holder)) {
            a.run(h.web, "window.__detox && window.__detox.foregrounded && window.__detox.foregrounded();")
        }
        if (site != null && !a.chooserShowing) a.holders[site]?.refresh?.visibility = View.VISIBLE
        MessageAlerts.appResumed(a)
    }

    fun destroy(a: MainActivity) {
        SoundService.stop(a)
        for (h in extraHolders(a)) runCatching { h.web.destroy() }
        CommentsSheet.reset()
        MiniPlayer.reset()
        Dock.reset()
    }

    fun diagnostics(a: MainActivity): List<String> =
        MiniPlayer.diagnostics() + Translator.diagnostics() + CommentsSheet.diagnostics() +
            listOf("sound service: ${if (SoundService.running) "running" else "off"}") + MessageAlerts.diagnostics(a)
}
