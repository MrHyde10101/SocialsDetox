package com.yali.socialsdetox

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.core.view.ViewCompat
import kotlin.math.abs

/**
 * The app's root view. It watches for a swipe in from the right edge (in a band around the
 * middle that Android's own back gesture leaves alone) and opens the dock; every other touch
 * goes to the pages as usual.
 */
@SuppressLint("ViewConstructor")
class RootLayout(context: Context) : FrameLayout(context) {
    var band: (() -> Rect?)? = null
    var onEdgeSwipe: (() -> Unit)? = null
    private var tracking = false
    private var startX = 0f
    private var startY = 0f

    override fun onInterceptTouchEvent(e: MotionEvent): Boolean {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                val r = band?.invoke()
                tracking = r != null && r.contains(e.x.toInt(), e.y.toInt())
                startX = e.x
                startY = e.y
            }
            MotionEvent.ACTION_MOVE -> if (tracking) {
                val dx = startX - e.x
                val dy = abs(e.y - startY)
                val d = resources.displayMetrics.density
                if (dy > 40 * d) tracking = false
                else if (dx > 24 * d && dx > dy * 1.5f) {
                    tracking = false
                    onEdgeSwipe?.invoke()
                    return true
                }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> tracking = false
        }
        return false
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean = true
}

/** The dock: the three apps and Settings, at the right edge (the iPhone app's DockView). */
object Dock {
    private var scrim: FrameLayout? = null
    private var enabled = false

    private fun dp(a: MainActivity, v: Float) = (v * a.resources.displayMetrics.density).toInt()

    fun install(a: MainActivity) {
        val root = a.root as? RootLayout ?: return
        root.band = { band(a) }
        root.onEdgeSwipe = { open(a) }
        root.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> exclude(a) }
    }

    /** The band at the right edge, around the middle of the screen. */
    private fun band(a: MainActivity): Rect? {
        if (!enabled || scrim != null) return null
        val root = a.root
        val h = dp(a, 200f)
        val w = dp(a, 22f)
        val top = (root.height - h) / 2
        return Rect(root.width - w, top, root.width, top + h)
    }

    /** Android's back gesture leaves that band to the app. */
    private fun exclude(a: MainActivity) {
        val r = band(a)
        ViewCompat.setSystemGestureExclusionRects(a.root, if (r == null) emptyList() else listOf(r))
    }

    /** Only on a site (not the home screen), and not while swiping through stories. */
    fun update(a: MainActivity) {
        val site = a.activeSite
        val page = site?.let { a.holders[it]?.page } ?: ""
        enabled = !a.chooserShowing && site != null && !(site != Site.YOUTUBE && page == "stories")
        exclude(a)
    }

    private fun open(a: MainActivity) {
        if (scrim != null) return
        a.root.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
        val night = (a.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES
        val s = FrameLayout(a).apply {
            setBackgroundColor(Color.argb(40, 0, 0, 0))
            isClickable = true
            setOnClickListener { close(a) }
        }
        val panel = LinearLayout(a).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            val pad = dp(a, 10f)
            setPadding(pad, pad, pad, pad)
            background = GradientDrawable().apply {
                setColor(if (night) Color.argb(235, 38, 38, 40) else Color.argb(240, 255, 255, 255))
                cornerRadius = dp(a, 30f).toFloat()
            }
            elevation = dp(a, 12f).toFloat()
            isClickable = true
        }
        for (site in Site.entries) {
            panel.addView(item(a, site.icon, site.gradient, site == a.activeSite, night) {
                close(a)
                a.show(site)
            }, itemParams(a, panel.childCount > 0))
        }
        val gearColors = if (night) intArrayOf(Color.rgb(72, 72, 74), Color.rgb(58, 58, 60)) else intArrayOf(Color.rgb(142, 142, 147), Color.rgb(118, 118, 122))
        panel.addView(item(a, R.drawable.ic_settings, gearColors, false, night) {
            close(a)
            SettingsDialog.show(a)
        }, itemParams(a, true))
        s.addView(panel, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.END or Gravity.CENTER_VERTICAL).apply {
            marginEnd = dp(a, 12f)
        })
        a.root.addView(s, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        scrim = s
        exclude(a)
        panel.translationX = dp(a, 100f).toFloat()
        panel.alpha = 0f
        panel.animate().translationX(0f).alpha(1f).setDuration(180).start()
    }

    private fun itemParams(a: MainActivity, gap: Boolean) = LinearLayout.LayoutParams(dp(a, 56f), dp(a, 56f)).apply {
        if (gap) topMargin = dp(a, 10f)
    }

    private fun item(a: MainActivity, icon: Int, colors: IntArray, current: Boolean, night: Boolean, action: () -> Unit): View =
        ImageView(a).apply {
            setImageResource(icon)
            setColorFilter(Color.WHITE)
            val pad = dp(a, 15f)
            setPadding(pad, pad, pad, pad)
            background = GradientDrawable(GradientDrawable.Orientation.TL_BR, colors).apply {
                shape = GradientDrawable.OVAL
                if (current) setStroke(dp(a, 3f), if (night) Color.WHITE else Color.rgb(28, 28, 30))
            }
            setOnClickListener { action() }
        }

    fun close(a: MainActivity) {
        val s = scrim ?: return
        scrim = null
        a.root.removeView(s)
        exclude(a)
    }

    fun back(a: MainActivity): Boolean {
        if (scrim == null) return false
        close(a)
        return true
    }

    fun reset() {
        scrim = null
        enabled = false
    }
}
