package com.yali.socialsdetox

import android.content.Context
import org.json.JSONObject

/** User switches, passed to the filter engine as JSON (same keys as the iPhone app's Prefs.swift). */
data class Prefs(
    /** Keep reels from accounts you follow in the Instagram home feed. */
    val followedReels: Boolean = true,
    /** Show Instagram's Explore grid (strangers' posts). Search works either way. */
    val exploreGrid: Boolean = false,
    /** Instagram's home opens its Following feed (no stories row). */
    val followingOnly: Boolean = false,
    /** Keep the Shorts shelf on YouTube's Subscriptions feed and channel pages. */
    val subscriptionShorts: Boolean = true,
    /** Block ads. */
    val blockAds: Boolean = true,
    /** Keep a playing YouTube video's sound going when you leave the app (the iPhone app's old name). */
    val pip: Boolean = true,
    /** YouTube goes on to the next video by itself when one ends. */
    val autoplayNext: Boolean = false,
    /** Instagram's home feed: at most this many posts (0 = no limit). */
    val feedMax: Int = 0,
    /** Facebook's home feed: at most this many posts (0 = no limit). */
    val fbFeedMax: Int = 0,
    /** Notifications of new Instagram messages (MessageAlerts). */
    val messageAlerts: Boolean = false
) {
    /** What the page gets. The mini player is always on (as on the iPhone); pages never run under the bars. */
    fun json(): String = JSONObject()
        .put("followedReels", followedReels)
        .put("exploreGrid", exploreGrid)
        .put("followingOnly", followingOnly)
        .put("subscriptionShorts", subscriptionShorts)
        .put("blockAds", blockAds)
        .put("pip", pip)
        .put("autoplayNext", autoplayNext)
        .put("miniPlayer", true)
        .put("edgeToEdge", false)
        .put("feedMax", feedMax)
        .put("fbFeedMax", fbFeedMax)
        .put("messageAlerts", messageAlerts)
        .toString()

    /** For native redirects (ifPref / unlessPref). */
    fun bool(name: String): Boolean = when (name) {
        "followedReels" -> followedReels
        "exploreGrid" -> exploreGrid
        "followingOnly" -> followingOnly
        "subscriptionShorts" -> subscriptionShorts
        "blockAds" -> blockAds
        "pip" -> pip
        "autoplayNext" -> autoplayNext
        "miniPlayer" -> true
        else -> false
    }

    fun save(context: Context) {
        context.getSharedPreferences("socials", Context.MODE_PRIVATE).edit().putString("prefs.v1", json()).apply()
    }

    companion object {
        fun load(context: Context): Prefs {
            val text = context.getSharedPreferences("socials", Context.MODE_PRIVATE).getString("prefs.v1", null)
                ?: return Prefs()
            return try {
                val o = JSONObject(text)
                val d = Prefs()
                Prefs(
                    followedReels = o.optBoolean("followedReels", d.followedReels),
                    exploreGrid = o.optBoolean("exploreGrid", d.exploreGrid),
                    followingOnly = o.optBoolean("followingOnly", d.followingOnly),
                    subscriptionShorts = o.optBoolean("subscriptionShorts", d.subscriptionShorts),
                    blockAds = o.optBoolean("blockAds", d.blockAds),
                    pip = o.optBoolean("pip", d.pip),
                    autoplayNext = o.optBoolean("autoplayNext", d.autoplayNext),
                    feedMax = o.optInt("feedMax", d.feedMax),
                    fbFeedMax = o.optInt("fbFeedMax", d.fbFeedMax),
                    messageAlerts = o.optBoolean("messageAlerts", d.messageAlerts)
                )
            } catch (e: Exception) {
                Prefs()
            }
        }
    }
}
