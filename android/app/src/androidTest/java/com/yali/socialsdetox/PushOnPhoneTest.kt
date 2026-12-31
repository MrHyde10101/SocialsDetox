package com.yali.socialsdetox

import android.app.NotificationManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.webkit.CookieManager
import android.webkit.WebResourceResponse
import androidx.core.app.NotificationCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.FixMethodOrder
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.MethodSorters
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
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class PushOnPhoneTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext

    /** Turning the setting on, with a stand-in for Instagram's website: address from Google, sign-up, the chats; then off. */
    @Test fun a_signsUp() {
        fun page(type: String, text: String) = WebResourceResponse(type, "utf-8", text.byteInputStream())
        val asked = java.util.Collections.synchronizedList(ArrayList<String>())
        MessageAlerts.standIn = { r ->
            asked.add(r.method + " " + r.url.path + " " + (r.requestHeaders["x-csrftoken"] ?: r.requestHeaders["X-CSRFToken"] ?: "-"))
            when (r.url.path) {
                "/" -> page("text/html", "<html><body><img src='/a.png'><script src='/b.js'></script><script>[\"DTSGInitialData\",[],{\"token\":\"abc:1\"},1]</script></body></html>")
                "/api/v1/web/push/register/" -> page("application/json", "{\"status\":\"ok\"}")
                else -> null
            }
        }
        val jar = CookieManager.getInstance()
        for (cookie in listOf("ds_user_id=100000001", "csrftoken=made-up", "mid=made-up")) jar.setCookie("https://www.instagram.com/", "$cookie; path=/; secure")
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            Thread.sleep(6000)
            scenario.onActivity { a ->
                // the chats page asks its own fetch: a made-up inbox
                val inbox = "{inbox:{threads:[{thread_id:'340282366841710300949128123456789012345',thread_v2_id:'104500000000001',thread_title:'maya_c',users:[{pk:'10000000077',username:'maya_c',full_name:'Maya',profile_pic_url:''}],items:[]}]}}"
                a.holders[Site.INSTAGRAM]!!.web.loadDataWithBaseURL("https://www.instagram.com/", "<html><body><script>window.fetch=function(){return Promise.resolve(new Response(JSON.stringify($inbox)))}</script></body></html>",
                    "text/html", "utf-8", "https://www.instagram.com/")
            }
            Thread.sleep(4000)
            var problem: String? = "nothing said"
            // off and on again before the first sign-up is through: the second one counts
            scenario.onActivity { a -> MessageAlerts.set(a, true) {} }
            Thread.sleep(1500)
            scenario.onActivity { a -> MessageAlerts.set(a, false) {} }
            for (attempt in 1..5) {
                val wait = CountDownLatch(1)
                scenario.onActivity { a -> MessageAlerts.set(a, true) { problem = it; wait.countDown() } }
                wait.await(120, TimeUnit.SECONDS)
                if (problem?.startsWith("Google didn't") != true) break
                Thread.sleep(10_000)   // (a fresh emulator needs a while until Google knows it)
            }
            var said = ""
            scenario.onActivity { a -> said = MessageAlerts.diagnostics(a).joinToString("\n") }
            assertNull("$said\n$asked", problem)
            assertTrue(said, "Instagram said ok (HTTP 200, token yes" in said)
            assertNotNull(PushStore.keys(app)); assertNotNull(PushStore.channel(app))
            assertTrue("$asked", asked.any { it == "POST /api/v1/web/push/register/ made-up" })
            for (i in 1..30) { if (PushStore.chats(app).isNotEmpty()) break; Thread.sleep(500) }
            assertEquals(listOf("104500000000001", "340282366841710300949128123456789012345"), PushStore.chats(app).firstOrNull()?.ids)
            scenario.onActivity { a -> MessageAlerts.set(a, false) {} }
            assertNull(PushStore.keys(app)); assertNull(PushStore.channel(app)); assertEquals(0, PushStore.chats(app).size); assertFalse(Prefs.load(app).messageAlerts)
            Thread.sleep(3000)
        }
        MessageAlerts.standIn = null
        jar.removeAllCookies(null)
    }

    @Test fun b_aMessageComes() {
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
            InstrumentationRegistry.getInstrumentation().runOnMainSync { GooglePush.ask(app, key, PushStore.channelOrNew(app)) { a, t -> address = a; trouble = t; wait.countDown() } }
            wait.await(60, TimeUnit.SECONDS)
            if (address != null) break
            Thread.sleep(10_000)
        }
        assertNotNull("no address from Google: $trouble", address)
        Thread.sleep(8000)   // as the app waits before it tells Instagram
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
        Thread.sleep(3000)
        assertEquals("chat-104500000000001", shown()?.shortcutId)
        assertEquals("no names behind the app's icon", 0, ShortcutManagerCompat.getDynamicShortcuts(app).size)
        // Android knows it as a chat: shown with the person's picture in place of the app's icon
        assertEquals(1, ShortcutManagerCompat.getShortcuts(app, ShortcutManagerCompat.FLAG_MATCH_CACHED).size)
    }
}
