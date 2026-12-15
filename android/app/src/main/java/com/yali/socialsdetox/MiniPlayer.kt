package com.yali.socialsdetox

import android.annotation.SuppressLint
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.ProgressBar
import org.json.JSONObject
import kotlin.math.abs

/**
 * YouTube's floating mini player (the iPhone app's MiniPlayerView and swapToMini/expandMini).
 * Pulling a playing video down, or Back on it: the video page itself shrinks into the corner
 * (nothing reloads) and the page you came from takes its place. Tap it to make it big again,
 * drag it around, throw it down to close it.
 */
object MiniPlayer {
    private class State(val videoId: String, val swapped: Boolean) {
        var paused = false
        var started = swapped
    }

    /** The page shown in the mini player. */
    var holder: MainActivity.Holder? = null; private set
    /** The browse page kept behind a video made big again (Back returns to it with nothing reloaded). */
    var parked: MainActivity.Holder? = null; private set
    private var state: State? = null
    private var controls: FrameLayout? = null
    private var playIcon: ImageView? = null
    private var cover: View? = null
    private var onLeft = false
    private var savedY = -1f
    private var dragX = 0f
    private var dragY = 0f
    private var unmuteAfterLoad = false
    private var opened = 0

    val active: Boolean get() = state != null

    fun message(a: MainActivity, h: MainActivity.Holder, type: String, body: JSONObject): Boolean {
        if (h === holder) {
            if (type == "miniPlaying") {
                state?.started = true
                cover?.visibility = View.GONE
            }
            // its video ended and stays there (autoplay next video off): the button shows "play"
            if (type == "miniState") showPaused(body.optBoolean("paused"))
            return true
        }
        if (h === parked) {
            if (type == "page") h.page = body.optString("page")
            return true
        }
        if (h.site != Site.YOUTUBE || h.role != MainActivity.Role.SITE || a.holders[Site.YOUTUBE] !== h) return false
        when (type) {
            "minimize" -> {
                val id = body.optString("id")
                if (body.optBoolean("swap")) swap(a, id, body.optBoolean("paused")) else start(a, id, body.optDouble("time", 0.0))
                return true
            }
            "watching" -> { close(a); return true }
            "expandMini" -> { if (state != null) expand(a); return true }
            "page" -> {
                // left the video page you came back to: the page parked behind it isn't needed
                if (body.optString("page") != "watch") releaseParked(a)
                return false
            }
        }
        return false
    }

    private fun dp(a: MainActivity, v: Float) = v * a.resources.displayMetrics.density

    /** The last page in a video page's history that isn't a video (where you came from). */
    private fun browseUrl(web: WebView): String? {
        val list = web.copyBackForwardList()
        for (i in list.currentIndex - 1 downTo 0) {
            val url = list.getItemAtIndex(i)?.url ?: continue
            val uri = android.net.Uri.parse(url)
            if (Site.owner(uri.host ?: "") != Site.YOUTUBE) continue
            val path = uri.path ?: "/"
            if (path.startsWith("/watch") || path.startsWith("/shorts")) continue
            return url
        }
        return null
    }

    private fun swap(a: MainActivity, id: String, paused: Boolean) {
        val player = a.holders[Site.YOUTUBE] ?: return
        if (state != null) close(a)
        val browse = parked?.also { parked = null } ?: a.makeHolder(Site.YOUTUBE, MainActivity.Role.SITE).also {
            it.web.loadUrl(browseUrl(player.web) ?: Site.YOUTUBE.homeUrl)
        }
        a.addSiteView(browse)
        browse.refresh.visibility = if (a.activeSite == Site.YOUTUBE && !a.chooserShowing) View.VISIBLE else View.INVISIBLE
        browse.web.onResume()
        a.holders[Site.YOUTUBE] = browse
        holder = player
        player.refresh.isEnabled = false
        a.run(player.web, "window.__detox && window.__detox.enterMini && window.__detox.enterMini();")
        state = State(id, true).also { it.paused = paused }
        opened++
        player.web.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
        a.note("video moved into the mini player")
        showControls(a)
        layout(a)
        syncMiniVideo(a)
    }

    /** The video page is already going elsewhere: the video starts again in a separate mini page. */
    private fun start(a: MainActivity, id: String, time: Double) {
        if (id.isEmpty() || state?.videoId == id) return
        if (state != null) close(a)
        val h = a.makeHolder(Site.YOUTUBE, MainActivity.Role.MINI)
        h.refresh.isEnabled = false
        a.webArea.addView(h.refresh, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        h.web.loadUrl("https://m.youtube.com/watch?v=$id&t=${maxOf(0, time.toInt())}s")
        holder = h
        state = State(id, false)
        opened++
        a.note("mini player: separate page for $id")
        showControls(a)
        layout(a)
        syncMiniVideo(a)
    }

    private fun syncMiniVideo(a: MainActivity) {
        val id = (state?.videoId ?: "").filter { it.isLetterOrDigit() || it == '-' || it == '_' }
        val arg = if (id.isEmpty()) "null" else "'$id'"
        a.run(a.holders[Site.YOUTUBE]?.web, "window.__detox && window.__detox.setMiniVideo && window.__detox.setMiniVideo($arg);")
    }

    fun expand(a: MainActivity) {
        val st = state ?: return
        a.run(a.holders[Site.YOUTUBE]?.web, "window.__detox && window.__detox.setMiniVideo && window.__detox.setMiniVideo(null);")
        val player = holder
        if (st.swapped && player != null) {
            // the video page comes back full size, exactly where it was
            a.run(player.web, "window.__detox && window.__detox.exitMini && window.__detox.exitMini();")
            val browse = a.holders[Site.YOUTUBE]
            if (browse != null && browse !== player) {
                releaseParked(a)
                parked = browse
                browse.refresh.visibility = View.INVISIBLE
            }
            fullSize(player)
            player.refresh.isEnabled = true
            a.holders[Site.YOUTUBE] = player
            holder = null
            state = null
            removeControls(a)
            if (a.activeSite != Site.YOUTUBE || a.chooserShowing) a.show(Site.YOUTUBE) else player.refresh.visibility = View.VISIBLE
            for (delay in listOf(350L, 1200L)) {
                a.main.postDelayed({
                    if (a.holders[Site.YOUTUBE] === player) a.run(player.web, "window.__detox && window.__detox.afterExpand && window.__detox.afterExpand();")
                }, delay)
            }
            return
        }
        a.evaluate(player?.web, "window.__detox ? window.__detox.miniTime() : '0'") { value ->
            val seconds = value.toDoubleOrNull()?.toInt() ?: 0
            close(a)
            unmuteAfterLoad = true
            a.open("https://m.youtube.com/watch?v=${st.videoId}&t=${seconds}s", Site.YOUTUBE)
        }
    }

    fun close(a: MainActivity) {
        if (state == null) return
        a.run(a.holders[Site.YOUTUBE]?.web, "window.__detox && window.__detox.setMiniVideo && window.__detox.setMiniVideo(null);")
        val h = holder
        holder = null
        state = null
        removeControls(a)
        if (h != null) {
            a.webArea.removeView(h.refresh)
            runCatching { h.web.destroy() }
        }
    }

    private fun releaseParked(a: MainActivity) {
        val p = parked ?: return
        parked = null
        a.webArea.removeView(p.refresh)
        runCatching { p.web.destroy() }
    }

    private fun fullSize(h: MainActivity.Holder) {
        val r = h.refresh
        r.scaleX = 1f
        r.scaleY = 1f
        r.translationX = 0f
        r.translationY = 0f
        r.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    }

    private fun toggle(a: MainActivity) {
        a.evaluate(holder?.web, "window.__detox ? window.__detox.miniToggle() : 'none'") { result ->
            showPaused(result == "paused")
        }
    }

    private fun showPaused(paused: Boolean) {
        state?.paused = paused
        playIcon?.setImageResource(if (state?.paused == true) R.drawable.ic_play_arrow else R.drawable.ic_pause)
    }

    // MARK: - The floating box

    private fun roundButton(a: MainActivity, icon: Int, action: () -> Unit): ImageView = ImageView(a).apply {
        setImageResource(icon)
        setColorFilter(Color.WHITE)
        val pad = dp(a, 6f).toInt()
        setPadding(pad, pad, pad, pad)
        background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.argb(140, 0, 0, 0))
        }
        setOnClickListener { action() }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun showControls(a: MainActivity) {
        removeControls(a)
        val c = FrameLayout(a)
        val st = state
        val blank = View(a).apply {
            setBackgroundColor(Color.BLACK)
            visibility = if (st?.started == true) View.GONE else View.VISIBLE
        }
        val spin = ProgressBar(a)
        val coverBox = FrameLayout(a).apply {
            addView(blank, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            addView(spin, FrameLayout.LayoutParams(dp(a, 28f).toInt(), dp(a, 28f).toInt(), Gravity.CENTER))
            visibility = if (st?.started == true) View.GONE else View.VISIBLE
        }
        c.addView(coverBox, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        cover = coverBox
        val size = dp(a, 28f).toInt()
        val margin = dp(a, 6f).toInt()
        c.addView(roundButton(a, R.drawable.ic_close) { close(a) },
            FrameLayout.LayoutParams(size, size, Gravity.TOP or Gravity.END).apply { setMargins(margin, margin, margin, margin) })
        val play = roundButton(a, if (st?.paused == true) R.drawable.ic_play_arrow else R.drawable.ic_pause) { toggle(a) }
        c.addView(play, FrameLayout.LayoutParams(size, size, Gravity.BOTTOM or Gravity.START).apply { setMargins(margin, margin, margin, margin) })
        playIcon = play
        c.elevation = dp(a, 12f)
        c.setOnTouchListener(Drag(a))
        a.webArea.addView(c, FrameLayout.LayoutParams(1, 1, Gravity.TOP or Gravity.START))
        controls = c
    }

    private fun removeControls(a: MainActivity) {
        controls?.let { a.webArea.removeView(it) }
        controls = null
        playIcon = null
        cover = null
    }

    /** Places the box: the page keeps the screen's width (its video fills it) and is drawn small. */
    fun layout(a: MainActivity) {
        val h = holder ?: return
        val c = controls ?: return
        val w = a.webArea.width
        val hh = a.webArea.height
        if (w <= 0 || hh <= 0) { a.webArea.post { layout(a) }; return }
        val mw = minOf(w * 0.48f, dp(a, 240f))
        val mh = mw * 9f / 16f
        val fullH = (w * 9f / 16f).toInt()
        val lp = h.refresh.layoutParams as? FrameLayout.LayoutParams
        if (lp == null || lp.width != w || lp.height != fullH) {
            h.refresh.layoutParams = FrameLayout.LayoutParams(w, fullH, Gravity.TOP or Gravity.START)
        }
        val s = mw / w
        h.refresh.pivotX = 0f
        h.refresh.pivotY = 0f
        h.refresh.scaleX = s
        h.refresh.scaleY = s
        val defaultY = hh - mh - dp(a, 72f)
        val baseY = (if (savedY < 0) defaultY else savedY).coerceIn(dp(a, 8f), maxOf(dp(a, 8f), hh - mh - dp(a, 8f)))
        val baseX = if (onLeft) dp(a, 12f) else w - mw - dp(a, 12f)
        h.refresh.translationX = baseX + dragX
        h.refresh.translationY = baseY + dragY
        h.refresh.visibility = View.VISIBLE
        val clp = c.layoutParams as FrameLayout.LayoutParams
        if (clp.width != mw.toInt() || clp.height != mh.toInt()) {
            clp.width = mw.toInt()
            clp.height = mh.toInt()
            c.layoutParams = clp
        }
        c.translationX = baseX + dragX
        c.translationY = baseY + dragY
        h.refresh.bringToFront()
        c.bringToFront()
    }

    /** Drag it anywhere; a flick down from the bottom third (or past the edge) closes it; a tap makes it big. */
    private class Drag(val a: MainActivity) : View.OnTouchListener {
        var downX = 0f
        var downY = 0f
        var dragging = false
        var tracker: VelocityTracker? = null

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouch(v: View, e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = e.rawX
                    downY = e.rawY
                    dragging = false
                    tracker = VelocityTracker.obtain().also { it.addMovement(e) }
                }
                MotionEvent.ACTION_MOVE -> {
                    tracker?.addMovement(e)
                    val dx = e.rawX - downX
                    val dy = e.rawY - downY
                    if (!dragging && (abs(dx) > dp(a, 6f) || abs(dy) > dp(a, 6f))) dragging = true
                    if (dragging) {
                        dragX = dx
                        dragY = dy
                        layout(a)
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    tracker?.addMovement(e)
                    tracker?.computeCurrentVelocity(1000)
                    val vx = tracker?.xVelocity ?: 0f
                    val vy = tracker?.yVelocity ?: 0f
                    tracker?.recycle()
                    tracker = null
                    if (!dragging) {
                        if (e.actionMasked == MotionEvent.ACTION_UP) expand(a)
                        return true
                    }
                    finishDrag(vx, vy)
                }
            }
            return true
        }

        private fun finishDrag(vx: Float, vy: Float) {
            val w = a.webArea.width
            val hh = a.webArea.height
            val mw = minOf(w * 0.48f, dp(a, 240f))
            val mh = mw * 9f / 16f
            val defaultY = hh - mh - dp(a, 72f)
            val baseY = (if (savedY < 0) defaultY else savedY).coerceIn(dp(a, 8f), maxOf(dp(a, 8f), hh - mh - dp(a, 8f)))
            val baseX = if (onLeft) dp(a, 12f) else w - mw - dp(a, 12f)
            val down = dragY
            val across = abs(dragX)
            val density = a.resources.displayMetrics.density
            val flicked = down > dp(a, 24f) && vy > 600 * density && vy > abs(vx) * 1.2f && down > across * 0.6f
            val fromLow = baseY + mh / 2 > hh * 2f / 3f
            val landing = baseY + down + vy * 0.25f
            val pastEdge = down > dp(a, 20f) && down > across * 0.6f &&
                (if (fromLow) landing > hh - dp(a, 24f) else baseY + down + mh > hh - dp(a, 8f))
            if ((flicked && fromLow) || pastEdge) {
                dragX = 0f
                dragY = 0f
                close(a)
                return
            }
            if (flicked) {
                onLeft = baseX + mw / 2 + dragX + vx * 0.25f < w / 2f
                savedY = defaultY
            } else {
                onLeft = baseX + mw / 2 + dragX < w / 2f
                savedY = baseY + dragY
            }
            dragX = 0f
            dragY = 0f
            layout(a)
        }
    }

    // MARK: - App events

    fun back(a: MainActivity): Boolean {
        // Back on a video page: a playing video shrinks into the mini player, a paused one goes back
        if (a.chooserShowing || a.activeSite != Site.YOUTUBE) return false
        val h = a.holders[Site.YOUTUBE] ?: return false
        if (h.page != "watch") return false
        a.evaluate(h.web, "window.__detox && window.__detox.minimize ? window.__detox.minimize() : ''") { result ->
            if (result.isEmpty()) { if (h.web.canGoBack()) h.web.goBack() else a.showChooser() }
        }
        return true
    }

    fun siteShown(a: MainActivity, site: Site, previous: Site?) {
        val h = holder ?: return
        if (site == Site.YOUTUBE) {
            a.run(h.web, "window.__detox && window.__detox.cameBack && window.__detox.cameBack();")
        } else if (previous == Site.YOUTUBE) {
            a.run(h.web, "window.__detox && window.__detox.leave(${if (a.prefs.pip) "true" else "false"});")
        }
        layout(a)
    }

    fun pageFinished(a: MainActivity, h: MainActivity.Holder) {
        if (unmuteAfterLoad && h === a.holders[Site.YOUTUBE]) {
            unmuteAfterLoad = false
            a.run(h.web, "window.__detox && window.__detox.unmuteSoon && window.__detox.unmuteSoon();")
        }
        if (h === a.holders[Site.YOUTUBE] && state != null) syncMiniVideo(a)
    }

    fun viewDied(a: MainActivity, h: MainActivity.Holder) {
        if (h === holder) close(a)
        if (h === parked) releaseParked(a)
    }

    fun diagnostics(): List<String> {
        val st = state ?: return listOf("mini player: none (opened $opened)")
        return listOf("mini player: video ${st.videoId}, ${if (st.swapped) "the video page itself" else "a separate page"}, started ${st.started}, paused ${st.paused}; parked page: ${parked != null}")
    }

    fun reset() {
        holder = null
        parked = null
        state = null
        controls = null
    }
}
