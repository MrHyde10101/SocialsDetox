package com.yali.socialsdetox

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.view.Gravity
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.widget.FrameLayout
import org.json.JSONObject
import kotlin.math.abs

/**
 * Instagram's comments (and share window) in a sheet over the feed, whose video keeps playing
 * above it (the iPhone app's CommentsSheetView, builds 541–591). detox.js catches the tap on a
 * post's comment/share button and asks for the sheet; the sheet's own page runs the engine with
 * `sheet: true` (and `share: true` for the share window).
 */
object CommentsSheet {
    var holder: MainActivity.Holder? = null; private set
    private var page: MainActivity.Holder? = null
    private var panel: FrameLayout? = null
    private var fraction = 0.55f
    private var expanded = false
    private var topSent = -1000
    private var opened = 0
    private val notes = ArrayList<String>()
    private var animator: ValueAnimator? = null

    fun message(a: MainActivity, h: MainActivity.Holder, type: String, body: JSONObject): Boolean {
        if (h === holder) {
            when (type) {
                "sheetClose" -> close(a)
                "sheetInfo" -> {
                    notes.add(body.optString("text"))
                    while (notes.size > 10) notes.removeAt(0)
                }
            }
            return true
        }
        if (h.site != Site.INSTAGRAM || h.role != MainActivity.Role.SITE || a.holders[Site.INSTAGRAM] !== h) return false
        when (type) {
            "openComments" -> {
                val url = body.optString("url")
                val bottom = if (body.has("mediaBottom") && !body.isNull("mediaBottom")) body.optDouble("mediaBottom", Double.NaN) else Double.NaN
                open(a, h, url, bottom, body.optString("kind") == "share")
                return true
            }
            "closeComments" -> {
                if (h === page) close(a, tellPage = false)
                return true
            }
        }
        return false
    }

    private fun dp(a: MainActivity, v: Float) = (v * a.resources.displayMetrics.density).toInt()

    @SuppressLint("ClickableViewAccessibility")
    private fun open(a: MainActivity, from: MainActivity.Holder, url: String, mediaBottom: Double, share: Boolean) {
        close(a, tellPage = false)
        val host = Uri.parse(url).host ?: return
        if (!url.startsWith("https://") || !Site.INSTAGRAM.allows(host)) return
        page = from
        topSent = -1000
        expanded = false
        val h = a.makeHolder(Site.INSTAGRAM, MainActivity.Role.SHEET, share)
        h.refresh.isEnabled = false
        // the video plays in the feed, not twice
        h.web.settings.mediaPlaybackRequiresUserGesture = true
        h.web.loadUrl(url)
        holder = h
        opened++

        val area = a.webArea
        val areaH = if (area.height > 0) area.height else a.root.height
        val windowH = if (a.root.height > 0) a.root.height else areaH
        fraction = 0.55f
        if (!mediaBottom.isNaN() && windowH > 0) {
            val density = a.resources.displayMetrics.density
            val top = area.top + mediaBottom * density
            fraction = ((windowH - top) / windowH).toFloat().coerceIn(0.42f, 0.7f)
        }

        val radius = dp(a, 18f).toFloat()
        val p = FrameLayout(a)
        val bg = pageColor(a)
        p.background = GradientDrawable().apply {
            setColor(bg)
            cornerRadii = floatArrayOf(radius, radius, radius, radius, 0f, 0f, 0f, 0f)
        }
        p.outlineProvider = ViewOutlineProvider.BACKGROUND
        p.clipToOutline = true
        p.elevation = dp(a, 16f).toFloat()
        p.isClickable = true
        h.web.setBackgroundColor(bg)
        val stripH = dp(a, 26f)
        p.addView(h.refresh, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT).apply { topMargin = stripH })
        val strip = FrameLayout(a)
        val grip = View(a).apply {
            background = GradientDrawable().apply {
                setColor(Color.argb(110, 128, 128, 128))
                cornerRadius = dp(a, 3f).toFloat()
            }
        }
        strip.addView(grip, FrameLayout.LayoutParams(dp(a, 36f), dp(a, 5f), Gravity.CENTER))
        p.addView(strip, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, stripH, Gravity.TOP))
        strip.setOnTouchListener(DragHandler(a))

        val height = (areaH * fraction).toInt()
        area.addView(p, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, height, Gravity.BOTTOM))
        panel = p
        p.translationY = height.toFloat()
        p.animate().translationY(0f).setDuration(260).withEndAction { reportTop(a) }.start()
        a.note("comments sheet opened (${if (share) "share" else "comments"}, ${(fraction * 100).toInt()}%)")
    }

    /** Instagram's own background (white, or black in dark mode). */
    private fun pageColor(a: MainActivity): Int {
        val night = (a.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES
        return if (night) Color.BLACK else Color.WHITE
    }

    /** Where the sheet's top is, in the feed page's CSS px: the page closes it once the post has gone by. */
    private fun reportTop(a: MainActivity) {
        val p = panel ?: return
        val from = page ?: return
        val density = a.resources.displayMetrics.density
        val top = ((a.webArea.height - p.height + p.translationY) / density).toInt()
        if (abs(top - topSent) < 6) return
        topSent = top
        a.run(from.web, "window.__detox && __detox.csSheet && __detox.csSheet($top);")
    }

    private fun setHeight(a: MainActivity, px: Int) {
        val p = panel ?: return
        val lp = p.layoutParams
        lp.height = px.coerceAtLeast(0)
        p.layoutParams = lp
        p.post { reportTop(a) }
    }

    private fun animateHeight(a: MainActivity, to: Int, then: (() -> Unit)? = null) {
        val p = panel ?: return
        animator?.cancel()
        animator = ValueAnimator.ofInt(p.height, to).apply {
            duration = 220
            addUpdateListener { setHeight(a, it.animatedValue as Int) }
            addListener(object : android.animation.AnimatorListenerAdapter() {
                override fun onAnimationEnd(animation: android.animation.Animator) { then?.invoke() }
            })
            start()
        }
    }

    /** The grip: drag up for the whole screen, down to close. */
    private class DragHandler(val a: MainActivity) : View.OnTouchListener {
        var startY = 0f
        var startH = 0
        var tracker: VelocityTracker? = null

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouch(v: View, e: MotionEvent): Boolean {
            val p = panel ?: return false
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    startY = e.rawY
                    startH = p.height
                    tracker = VelocityTracker.obtain().also { it.addMovement(e) }
                }
                MotionEvent.ACTION_MOVE -> {
                    tracker?.addMovement(e)
                    val h = (startH - (e.rawY - startY)).toInt().coerceIn(0, a.webArea.height)
                    setHeight(a, h)
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    tracker?.addMovement(e)
                    tracker?.computeCurrentVelocity(1000)
                    val vy = tracker?.yVelocity ?: 0f
                    tracker?.recycle()
                    tracker = null
                    val areaH = a.webArea.height
                    val rest = (areaH * fraction).toInt()
                    val h = p.height
                    when {
                        vy > 1500 || h < rest * 0.6f -> animateHeight(a, 0) { close(a) }
                        vy < -1500 || h > (rest + areaH) / 2 -> { expanded = true; animateHeight(a, areaH) }
                        else -> { expanded = false; animateHeight(a, rest) }
                    }
                }
            }
            return true
        }
    }

    /** The keyboard or the bars changed the room: the sheet stays inside it. */
    fun layout(a: MainActivity) {
        val p = panel ?: return
        val areaH = a.webArea.height
        if (areaH <= 0) return
        val want = if (expanded) areaH else minOf(p.layoutParams.height, areaH)
        if (want != p.layoutParams.height) setHeight(a, want)
    }

    fun close(a: MainActivity, tellPage: Boolean = true) {
        animator?.cancel()
        animator = null
        val h = holder
        holder = null
        panel?.let { a.webArea.removeView(it) }
        panel = null
        if (h != null) {
            runCatching { h.web.stopLoading() }
            runCatching { h.web.destroy() }
        }
        if (tellPage && h != null) a.run(page?.web, "window.__detox && __detox.csClosed && __detox.csClosed();")
        page = null
    }

    fun back(a: MainActivity): Boolean {
        val h = holder ?: return false
        if (h.web.canGoBack()) h.web.goBack() else close(a)
        return true
    }

    fun diagnostics(): List<String> {
        val out = ArrayList<String>()
        out.add("comments sheet: opened $opened, ${if (holder != null) "open (${holder?.web?.url})" else "closed"}")
        if (notes.isNotEmpty()) {
            out.add("==== Instagram sheet (latest)")
            out.addAll(notes)
        }
        return out
    }

    fun reset() {
        holder = null
        page = null
        panel = null
    }
}
