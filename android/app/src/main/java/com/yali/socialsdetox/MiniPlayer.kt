package com.yali.socialsdetox

import android.annotation.SuppressLint
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Typeface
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
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import org.json.JSONObject
import kotlin.math.abs

/**
 * YouTube's floating mini player (the iPhone app's MiniPlayerView and swapToMini/expandMini).
 * Pulling a playing video down, or Back on it: the video page itself shrinks into the corner
 * (nothing reloads) and the page you came from takes its place. Tap it to make it big again,
 * drag it around, throw it down to close it.
 *
 * And YouTube videos over the page they were tapped on (the iPhone app's openVideo, since 731): a
 * tapped video gets a page of its own, and the page you were on stays as it was underneath, so
 * pulling the video down (or Back) shows it again with nothing reloaded.
 */
object MiniPlayer {
    private class State(val videoId: String, val swapped: Boolean) {
        var paused = false
        var started = swapped
    }

    /** The page shown in the mini player. */
    var holder: MainActivity.Holder? = null; private set
    /** YouTube's pages under the one showing, the one right under it last. */
    val under = ArrayList<MainActivity.Holder>()
    /** The picture and title over a video's page while it loads. */
    private var opening: View? = null
    private var openingToken = 0
    private var openedOver = 0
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
        if (isUnder(h)) {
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
            "openVideo" -> { openVideo(a, body.optString("url"), body.optString("title"), body.optString("image")); return true }
            "videoUp" -> { endOpening(a); return true }
            "closeVideo" -> { closeVideo(a); return true }
            // YouTube's Home, from a page over your home page: that one, as you left it
            "page" -> return body.optString("page") == "home" && returnHome(a)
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
        endOpening(a)
        if (state != null) close(a)
        val browse = popUnder() ?: a.makeHolder(Site.YOUTUBE, MainActivity.Role.SITE).also {
            it.web.loadUrl(browseUrl(player.web) ?: Site.YOUTUBE.homeUrl)
        }
        surface(a, browse)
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

    // MARK: - Videos over the page they were tapped on

    fun isUnder(h: MainActivity.Holder) = under.any { it === h }

    private fun popUnder(): MainActivity.Holder? = if (under.isEmpty()) null else under.removeAt(under.size - 1)

    private fun pushUnder(a: MainActivity, h: MainActivity.Holder) {
        under.add(h)
        // three pages at most; the first one, home as a rule, always stays
        if (under.size > 3) drop(a, under.removeAt(1))
    }

    private fun drop(a: MainActivity, h: MainActivity.Holder) {
        a.webArea.removeView(h.refresh)
        runCatching { h.web.destroy() }
    }

    private fun shown(a: MainActivity) = a.activeSite == Site.YOUTUBE && !a.chooserShowing

    /** A page from underneath (or a new one) is the one showing. */
    private fun surface(a: MainActivity, h: MainActivity.Holder) {
        a.addSiteView(h)
        h.refresh.visibility = if (shown(a)) View.VISIBLE else View.INVISIBLE
        h.web.onResume()
        a.holders[Site.YOUTUBE] = h
        a.run(h.web, "window.__detox && window.__detox.edgesAgain && window.__detox.edgesAgain();")
    }

    /** Can a link to a video open over the page showing? (Not over a video's page: that one goes on to it.) */
    fun canOpenOver(a: MainActivity, url: String): Boolean {
        val h = a.holders[Site.YOUTUBE] ?: return false
        if (opening != null || h.page == "watch") return false
        val uri = android.net.Uri.parse(url)
        val path = uri.path ?: ""
        return uri.host?.endsWith("youtu.be") == true || path.startsWith("/watch") || path.startsWith("/shorts/") || path.startsWith("/live/")
    }

    fun openVideo(a: MainActivity, url: String, title: String = "", image: String = "") {
        val browse = a.holders[Site.YOUTUBE] ?: return
        if (opening != null || Site.owner(android.net.Uri.parse(url).host ?: "") != Site.YOUTUBE) return
        if (state != null) close(a)
        val h = a.makeHolder(Site.YOUTUBE, MainActivity.Role.SITE)
        pushUnder(a, browse)
        a.addSiteView(h)                    // behind the page you're on, which goes once the video's is up
        h.refresh.visibility = browse.refresh.visibility
        h.refresh.isEnabled = false
        a.holders[Site.YOUTUBE] = h
        h.web.loadUrl(url)
        openedOver++
        a.note("video opened over the ${browse.page} page")
        showOpening(a, title, image)
    }

    private fun showOpening(a: MainActivity, title: String, image: String) {
        val night = (a.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES
        val dark = Color.rgb(15, 15, 15)
        val width = a.webArea.width
        val box = LinearLayout(a).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(if (night) dark else Color.WHITE)
            isClickable = true
            elevation = dp(a, 8f)
        }
        box.addView(View(a).apply { setBackgroundColor(if (night) dark else Color.WHITE) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(a, 48f).toInt()))
        val picture = ImageView(a).apply { scaleType = ImageView.ScaleType.CENTER_CROP; setBackgroundColor(Color.BLACK) }
        val player = FrameLayout(a).apply {
            addView(picture, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            addView(ProgressBar(a), FrameLayout.LayoutParams(dp(a, 36f).toInt(), dp(a, 36f).toInt(), Gravity.CENTER))
        }
        box.addView(player, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, width * 9 / 16))
        if (title.isNotEmpty()) box.addView(TextView(a).apply {
            text = title
            textSize = 18f
            maxLines = 2
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(if (night) Color.WHITE else dark)
            val pad = dp(a, 12f).toInt()
            setPadding(pad, pad, pad, pad)
        })
        a.webArea.addView(box, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        opening = box
        val token = ++openingToken
        box.translationY = a.webArea.height.toFloat()
        box.animate().translationY(0f).setDuration(240).start()
        if (image.startsWith("https://")) Thread {
            val bitmap = runCatching { java.net.URL(image).openStream().use { BitmapFactory.decodeStream(it) } }.getOrNull()
            if (bitmap != null) a.main.post { if (opening === box) picture.setImageBitmap(bitmap) }
        }.start()
        a.main.postDelayed({ if (openingToken == token) endOpening(a) }, 9000)
    }

    /** The video's page is up (or the video was put away): the picture goes, and the page under it. */
    private fun endOpening(a: MainActivity) {
        val box = opening ?: return
        opening = null
        openingToken++
        box.animate().cancel()
        a.webArea.removeView(box)
        under.lastOrNull()?.let {
            it.refresh.visibility = View.INVISIBLE
            it.web.onPause()
        }
    }

    /** Back from a video that isn't playing: its page goes, the one under it is as you left it. */
    fun closeVideo(a: MainActivity) {
        endOpening(a)
        val player = a.holders[Site.YOUTUBE] ?: return
        val browse = popUnder()
        if (browse == null) { player.web.loadUrl(Site.YOUTUBE.homeUrl); return }
        surface(a, browse)
        drop(a, player)
        syncMiniVideo(a)
    }

    /** The page showing went to YouTube's home while your home page is still there underneath. */
    private fun returnHome(a: MainActivity): Boolean {
        val home = under.firstOrNull() ?: return false
        if (home.page != "home") return false
        endOpening(a)
        val left = under.drop(1) + listOfNotNull(a.holders[Site.YOUTUBE])
        under.clear()
        surface(a, home)
        left.forEach { drop(a, it) }
        syncMiniVideo(a)
        return true
    }

    fun releaseUnder(a: MainActivity) {
        endOpening(a)
        val pages = under.toList()
        under.clear()
        pages.forEach { drop(a, it) }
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
                pushUnder(a, browse)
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
        if (opening != null) { closeVideo(a); return true }   // still loading: back to where you were
        if (h.page != "watch") return false
        a.evaluate(h.web, "window.__detox && window.__detox.minimize ? window.__detox.minimize(${h.web.canGoBack()}) : ''") { result ->
            if (result.isEmpty()) { if (h.web.canGoBack()) h.web.goBack() else a.showChooser() }
        }
        return true
    }

    fun siteShown(a: MainActivity, site: Site, previous: Site?) {
        if (site != Site.YOUTUBE) endOpening(a)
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
        if (under.removeAll { it === h }) drop(a, h)
    }

    fun diagnostics(): List<String> {
        val pages = "videos over the page: opened ${openedOver}x; under the page showing: ${if (under.isEmpty()) "nothing" else under.joinToString(", ") { it.page }}"
        val st = state ?: return listOf(pages, "mini player: none (opened $opened)")
        return listOf(pages, "mini player: video ${st.videoId}, ${if (st.swapped) "the video page itself" else "a separate page"}, started ${st.started}, paused ${st.paused}")
    }

    fun reset() {
        holder = null
        under.clear()
        opening = null
        state = null
        controls = null
    }
}
