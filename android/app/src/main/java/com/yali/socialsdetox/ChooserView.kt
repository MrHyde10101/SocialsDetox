package com.yali.socialsdetox

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.TextView
import androidx.core.content.ContextCompat

/** The home screen: the three apps as coloured cards, and Settings (like the iPhone app's ChooserView). */
@SuppressLint("ViewConstructor")
class ChooserView(
    context: Context,
    private val onChoose: (Site) -> Unit,
    private val onHome: (Site) -> Unit,
    private val onReload: (Site) -> Unit,
    private val onSettings: () -> Unit
) : FrameLayout(context) {
    private val badges = HashMap<Site, TextView>()

    private fun dp(v: Float): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics).toInt()

    init {
        setBackgroundColor(ContextCompat.getColor(context, R.color.launch_background))
        isClickable = true   // nothing under the home screen gets touches

        val header = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(24f), dp(8f), dp(12f), 0)
        }
        val title = TextView(context).apply {
            text = context.getString(R.string.app_name)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 34f)
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(primaryText())
        }
        header.addView(title, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        val gear = ImageButton(context).apply {
            setImageResource(R.drawable.ic_settings)
            setColorFilter(ContextCompat.getColor(context, R.color.text_secondary))
            setBackgroundColor(Color.TRANSPARENT)
            contentDescription = "Settings"
            setOnClickListener { onSettings() }
        }
        header.addView(gear, LinearLayout.LayoutParams(dp(48f), dp(48f)))
        addView(header, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT, Gravity.TOP))

        // the three apps in the middle of the screen
        val cards = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24f), 0, dp(24f), dp(12f))
        }
        for ((i, site) in Site.entries.withIndex()) {
            val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            if (i > 0) lp.topMargin = dp(16f)
            cards.addView(card(site), lp)
        }
        addView(cards, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER_VERTICAL))
    }

    private fun primaryText(): Int {
        val night = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES
        return if (night) Color.WHITE else Color.BLACK
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun card(site: Site): View {
        val row = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(120f)
            setPadding(dp(20f), dp(20f), dp(20f), dp(20f))
            background = GradientDrawable(GradientDrawable.Orientation.TL_BR, site.gradient).apply {
                cornerRadius = dp(28f).toFloat()
            }
            elevation = dp(2f).toFloat()
            isClickable = true
            isLongClickable = true
            contentDescription = site.title
        }

        val iconBox = FrameLayout(context)
        val icon = ImageView(context).apply {
            setImageResource(site.icon)
            setColorFilter(Color.WHITE)
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            setPadding(dp(17f), dp(17f), dp(17f), dp(17f))
            background = GradientDrawable().apply {
                setColor(Color.argb(46, 255, 255, 255))
                cornerRadius = dp(18f).toFloat()
            }
        }
        iconBox.addView(icon, FrameLayout.LayoutParams(dp(64f), dp(64f)).apply { setMargins(0, dp(8f), dp(8f), 0) })
        val badge = TextView(context).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            minWidth = dp(22f)
            minHeight = dp(22f)
            setPadding(dp(6f), 0, dp(6f), 0)
            background = GradientDrawable().apply {
                setColor(Color.rgb(255, 59, 48))
                cornerRadius = dp(11f).toFloat()
                setStroke(dp(1.5f), Color.WHITE)
            }
            visibility = View.GONE
        }
        iconBox.addView(badge, FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, dp(22f), Gravity.TOP or Gravity.END))
        badges[site] = badge
        row.addView(iconBox, LinearLayout.LayoutParams(dp(72f), dp(72f)).apply { topMargin = -dp(8f) })

        val name = TextView(context).apply {
            text = site.title
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setPadding(dp(10f), 0, 0, 0)
        }
        row.addView(name, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        val chevron = ImageView(context).apply {
            setImageResource(R.drawable.ic_chevron)
            setColorFilter(Color.WHITE)
            alpha = 0.6f
        }
        row.addView(chevron, LinearLayout.LayoutParams(dp(24f), dp(24f)))

        row.setOnTouchListener { v, e ->
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> v.animate().scaleX(0.97f).scaleY(0.97f).setDuration(120).start()
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> v.animate().scaleX(1f).scaleY(1f).setDuration(160).start()
            }
            false
        }
        row.setOnClickListener {
            it.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
            onChoose(site)
        }
        row.setOnLongClickListener { v ->
            PopupMenu(context, v, Gravity.END).apply {
                menu.add(0, 1, 0, "Open home page")
                menu.add(0, 2, 1, "Reload and open")
                setOnMenuItemClickListener { item ->
                    if (item.itemId == 1) onHome(site) else onReload(site)
                    true
                }
                show()
            }
            true
        }
        return row
    }

    fun setUnread(site: Site, count: Int) {
        val badge = badges[site] ?: return
        if (count <= 0) {
            badge.visibility = View.GONE
        } else {
            badge.text = if (count > 99) "99+" else count.toString()
            badge.visibility = View.VISIBLE
        }
    }
}
