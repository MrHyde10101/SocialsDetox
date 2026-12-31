package com.yali.socialsdetox

import android.app.NotificationManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.core.app.NotificationCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * On an emulator, with Google's real push service (android/ci/push.sh): the app gets an address there for
 * a made-up sender's key, that sender (web-push on the computer) sends a message shaped like Instagram's,
 * and it has to be shown. Made-up names; the address and keys are the emulator's own and go with it.
 */
@RunWith(AndroidJUnit4::class)
class PushOnPhoneTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext

    @Test fun aMessageComes() {
        val key = InstrumentationRegistry.getArguments().getString("key")!!
        Prefs.load(app).copy(messageAlerts = true).save(app)
        val face = Bitmap.createBitmap(150, 150, Bitmap.Config.ARGB_8888)
        Canvas(face).apply { drawColor(Color.rgb(250, 190, 90)); drawCircle(75f, 60f, 30f, Paint().apply { color = Color.rgb(120, 60, 30) }); drawCircle(75f, 150f, 55f, Paint().apply { color = Color.rgb(40, 110, 160) }) }
        PushStore.keepFace(app, "https://scontent.cdninstagram.com/test/maya.jpg", ByteArrayOutputStream().also { face.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray())
        PushStore.keep(app, listOf(Chat(listOf("104500000000001", "340282366841710300949128123456789012345"), "Maya", false, listOf(Chat.Person("10000000077", "maya_c", "Maya")))))

        var address: String? = null
        var trouble = ""
        for (attempt in 1..6) {   // (a fresh emulator needs a while until Google knows it)
            val wait = CountDownLatch(1)
            InstrumentationRegistry.getInstrumentation().runOnMainSync { GooglePush.ask(app, key) { a, t -> address = a; trouble = t; wait.countDown() } }
            wait.await(30, TimeUnit.SECONDS)
            if (address != null) break
            Thread.sleep(10_000)
        }
        assertNotNull("no address from Google: $trouble", address)
        val keys = PushStore.keysOrNew(app)
        File(app.filesDir, "address.json").writeText(JSONObject().put("endpoint", address)
            .put("keys", JSONObject().put("p256dh", PushCrypto.text(keys.public)).put("auth", PushCrypto.text(keys.auth))).toString())

        val manager = app.getSystemService(NotificationManager::class.java)
        val until = System.currentTimeMillis() + 150_000
        fun shown() = manager.activeNotifications.firstOrNull { it.tag == "chat-104500000000001" }?.notification
        fun texts() = shown()?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }?.messages ?: emptyList()
        while (System.currentTimeMillis() < until && texts().size < 2) Thread.sleep(500)
        val messages = texts()
        assertEquals("what came: " + PushStore.logLines(app), listOf("first, in the old encoding 🙂", "second, in the new one"), messages.map { it.text.toString() })
        assertEquals("maya_c", messages[0].person?.name)
        assertNotNull(messages[0].person?.icon)
        assertNotNull(shown()?.getLargeIcon())
        if (android.os.Build.VERSION.SDK_INT >= 33) assertEquals("chat-104500000000001", shown()?.shortcutId)
        Thread.sleep(3000)
    }
}
