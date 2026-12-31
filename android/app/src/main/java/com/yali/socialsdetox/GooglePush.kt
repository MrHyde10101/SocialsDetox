package com.yali.socialsdetox

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger

/**
 * An address at Google's push service for this app, as Chrome gets one for a website: it takes only
 * what the holder of `key` (Instagram) has signed, and passes it on as it is. Asked of the phone's own
 * Google Play services, without Google's libraries or an account there (the way UnifiedPush's
 * embedded FCM distributor and microG show).
 */
object GooglePush {
    private const val ADDRESS = "https://fcm.googleapis.com/fcm/send/"

    /**
     * Asks for the address, or gives it up. `channel` names it (PushStore.channel): each new one needs a new
     * name, since an address asked for under one that was given up comes back dead. Main thread.
     */
    fun ask(context: Context, key: String, channel: String, giveUp: Boolean = false, tries: Int = 3, done: (address: String?, problem: String) -> Unit) {
        once(context, key, channel, giveUp) { address, problem ->
            // (Google's services are now and then "not available" for a moment)
            if (address != null || giveUp || tries <= 1 || problem == NONE) done(address, problem)
            else Handler(Looper.getMainLooper()).postDelayed({ ask(context, key, channel, false, tries - 1, done) }, 4000)
        }
    }

    const val NONE = "no Google Play services"

    private fun once(context: Context, key: String, channel: String, giveUp: Boolean, done: (address: String?, problem: String) -> Unit) {
        val app = context.applicationContext
        val timer = Handler(Looper.getMainLooper())
        var link: ServiceConnection? = null
        var over = false
        fun finish(address: String?, problem: String) {
            if (over) return
            over = true
            timer.removeCallbacksAndMessages(null)
            link?.let { runCatching { app.unbindService(it) } }
            done(address, problem)
        }
        val answers = Messenger(object : Handler(Looper.getMainLooper()) {
            override fun handleMessage(m: Message) {
                if (m.arg1 != 1) return
                val data = m.data?.getBundle("data")
                val token = data?.getString("registration_id")
                if (token.isNullOrEmpty() || token.startsWith("|")) finish(null, data?.getString("error") ?: "no answer in it") else finish(ADDRESS + token, "")
            }
        })
        val connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
                val data = Bundle()
                data.putString("scope", "GCM")
                listOf("sender", "subscription", "X-subscription").forEach { data.putString(it, key) }
                listOf("subtype", "X-subtype").forEach { data.putString(it, channel) }
                if (giveUp) data.putString("delete", "1")
                val ask = Message.obtain()
                ask.what = 1
                ask.arg1 = 1
                ask.replyTo = answers
                ask.data = Bundle().apply { putBoolean("oneWay", false); putString("pkg", app.packageName); putBundle("data", data) }
                runCatching { Messenger(service).send(ask) }.onFailure { finish(null, "not taken") }
            }
            override fun onServiceDisconnected(name: ComponentName?) = finish(null, "cut off")
            override fun onNullBinding(name: ComponentName?) = finish(null, "refused")
        }
        link = connection
        val there = runCatching {
            app.bindService(Intent("com.google.android.c2dm.intent.REGISTER").setPackage("com.google.android.gms"), connection, Context.BIND_AUTO_CREATE)
        }.getOrDefault(false)
        if (!there) return finish(null, NONE)
        timer.postDelayed({ finish(null, "no answer in 15 seconds") }, 15_000)
    }
}
