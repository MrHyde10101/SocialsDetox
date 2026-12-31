package com.yali.socialsdetox

import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Shader
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import java.net.HttpURLConnection
import java.net.URL

/**
 * Android starts this for each notification Instagram sends, also when the app is closed: it opens the
 * encrypted message with the phone's key and shows it. Only Google Play services can call it (the
 * permission in the manifest). The counterpart of the iPhone app's SocialsNotify extension.
 */
class PushReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != "com.google.android.c2dm.intent.RECEIVE") return
        val c = context.applicationContext
        if (!Prefs.load(c).messageAlerts) return
        if (intent.getStringExtra("from") == "google.com/iid") {
            // the old address is no longer good: Instagram gets a new one the next time the app is open
            if (intent.getStringExtra("CMD")?.startsWith("RST") == true) { PushStore.remove(c, "done"); PushStore.remove(c, "channel") }
            return
        }
        if (intent.getStringExtra("subtype") != (PushStore.channel(c) ?: return)) return
        val body = intent.getByteArrayExtra("rawData") ?: return
        val reading = MessageAlerts.readingMessages
        val pending = goAsync()
        Thread {
            try { MessageLook.take(c, body, intent, reading) } catch (e: Exception) { PushStore.log(c, "failed", "not shown: ${e.javaClass.simpleName}") }
            pending.finish()
        }.start()
    }
}

/** Shows a message as one from its sender, with their picture; a tap opens the chat. */
object MessageLook {
    private const val MESSAGES = "messages"
    private const val OTHERS = "others"

    /** One that came in, opened and shown (not while you're reading your messages). Not on the main thread. */
    fun take(c: Context, body: ByteArray, intent: Intent, reading: Boolean) {
        fun header(name: String) = intent.getStringExtra(name) ?: ""
        val encoding = header("content-encoding")
        val note = try {
            val keys = PushStore.keys(c) ?: throw PushCrypto.Problem("no keys")
            PushNote.read(PushCrypto.open(body, encoding, header("encryption"), header("crypto-key"), keys)) ?: throw PushCrypto.Problem("not what was expected")
        } catch (e: Exception) {
            PushStore.log(c, "failed", "couldn't be opened: ${if (e is PushCrypto.Problem) e.message else e.javaClass.simpleName}, encoding ${encoding.take(20).ifEmpty { "-" }}, ${body.size} bytes")
            post(c, "instagram", builder(c, MESSAGES, "${PushNote.SITE}/direct/inbox/", ChatHint(), "instagram").setContentTitle("Instagram").setContentText("New notification"))
            return
        }
        if (!note.isMessage) {
            // likes, follows and the rest: in the list, without a sound
            PushStore.log(c, "others", note.shape)
            post(c, "instagram", builder(c, OTHERS, note.url, note.hint, "instagram").setContentTitle(note.title).setContentText(note.body))
            return
        }
        MessageAlerts.lastMessage = System.currentTimeMillis()
        val people = PushStore.chats(c).flatMap { it.people }
        val known = people.firstOrNull { it.id.isNotEmpty() && it.id == note.hint.user } ?: people.firstOrNull { it.name == note.sender || it.full == note.sender }
        var sender = note.sender; var words = note.words; var group = note.under
        if (known != null) {
            // "maya_c: hi" under "Maya Cohen": her own chat, not a group
            if (!note.hint.group && group != null && (group == known.name || group == known.full)) { sender = group; group = null }
            // "maya sent you a photo.", with no name of its own
            if (sender == "Instagram") {
                sender = known.name.ifEmpty { known.full }
                for (name in listOf(known.name, known.full)) if (name.isNotEmpty() && words.startsWith("$name ")) {
                    words = words.substring(name.length + 1).replaceFirstChar { it.uppercase() }
                }
            }
        }
        val address = note.picture.ifEmpty { known?.picture ?: "" }
        var face = PushStore.face(c, address)
        PushStore.log(c, "messages", note.shape + (if (face != null) ", kept picture" else "") + (if (reading) ", not shown: you were in your messages" else ""))
        if (reading) return
        val id = note.hint.user.ifEmpty { known?.id ?: sender }
        val time = System.currentTimeMillis()
        message(c, note.thread, sender, id, group, words, time, face, note.url, note.hint)
        if (face == null) {
            // shown at once; the picture is put in when it's here, without another sound
            face = fetch(address) ?: return
            PushStore.keepFace(c, address, face)
            message(c, note.thread, sender, id, group, words, time, face, note.url, note.hint, again = true)
        }
    }

    /** Not on the main thread. */
    @SuppressLint("MissingPermission")
    fun message(c: Context, tag: String, sender: String, id: String, group: String?, words: String, time: Long, face: ByteArray?,
                url: String, hint: ChatHint, again: Boolean = false) {
        val manager = c.getSystemService(NotificationManager::class.java)
        val shown = runCatching { manager.activeNotifications.firstOrNull { it.tag == tag }?.notification }.getOrNull()
        if (again && shown == null) return   // swiped away or opened meanwhile
        val picture = face?.let { round(it, false) }
        val person = Person.Builder().setName(sender).setKey(id).apply { if (picture != null) setIcon(IconCompat.createWithBitmap(picture)) }.build()
        val style = NotificationCompat.MessagingStyle(Person.Builder().setName("You").build())
        val before = shown?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }?.messages ?: emptyList()
        for (m in before.takeLast(6)) if (!(again && m.timestamp == time)) style.addMessage(m)
        style.addMessage(words, time, person)
        if (group != null) style.setConversationTitle(group).setGroupConversation(true)

        val b = builder(c, MESSAGES, url, hint, tag).setStyle(style).setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setWhen(time).setOnlyAlertOnce(again).setPriority(NotificationCompat.PRIORITY_HIGH)
        if (picture != null) b.setLargeIcon(picture)
        // Android 11 and later show the person in place of the app if the chat has a shortcut (older versions
        // show the picture on the right). It's taken back once Android has kept a copy for the notification:
        // names have no place in the menu behind the app's icon
        val asPerson = Build.VERSION.SDK_INT >= 30 && runCatching {
            ShortcutManagerCompat.pushDynamicShortcut(c, ShortcutInfoCompat.Builder(c, tag)
                .setShortLabel(group ?: sender).setLongLived(true)
                .setIntent(open(c, url, hint)).setPerson(person)
                .setIcon(face?.let { f -> round(f, true) }?.let { IconCompat.createWithAdaptiveBitmap(it) } ?: IconCompat.createWithResource(c, R.mipmap.ic_launcher))
                .build())
            b.setShortcutId(tag)
        }.isSuccess
        post(c, tag, b)
        if (!asPerson) return
        for (i in 1..20) {
            Thread.sleep(100)
            if (runCatching { manager.activeNotifications.any { it.tag == tag && it.notification.`when` == time } }.getOrDefault(true)) break
        }
        Thread.sleep(300)
        runCatching { ShortcutManagerCompat.removeDynamicShortcuts(c, listOf(tag)) }
    }

    private fun open(c: Context, url: String, hint: ChatHint) = Intent(c, MainActivity::class.java).setAction(MessageAlerts.OPEN)
        .putExtra("url", url).putExtra("chat", hint.pack()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun builder(c: Context, channel: String, url: String, hint: ChatHint, tag: String): NotificationCompat.Builder {
        c.getSystemService(NotificationManager::class.java).createNotificationChannel(
            if (channel == MESSAGES) NotificationChannel(MESSAGES, "Instagram messages", NotificationManager.IMPORTANCE_HIGH)
            else NotificationChannel(OTHERS, "Other Instagram notifications", NotificationManager.IMPORTANCE_LOW))
        return NotificationCompat.Builder(c, channel).setSmallIcon(R.drawable.ic_message).setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(c, tag.hashCode(), open(c, url, hint), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
    }

    @SuppressLint("MissingPermission")
    private fun post(c: Context, tag: String, b: NotificationCompat.Builder) {
        val m = NotificationManagerCompat.from(c)
        if (m.areNotificationsEnabled()) runCatching { m.notify(tag, 1, b.build()) }
    }

    /** The notifications of messages go: you're reading them. */
    fun clear(c: Context, all: Boolean = false) {
        val m = c.getSystemService(NotificationManager::class.java)
        runCatching { m.activeNotifications.filter { it.tag?.startsWith("chat-") == true || (all && it.tag == "instagram") }.forEach { m.cancel(it.tag, it.id) } }
        if (all) runCatching { ShortcutManagerCompat.removeAllDynamicShortcuts(c) }
    }

    /** A picture from Instagram's own servers. */
    private fun fetch(address: String): ByteArray? {
        if (!PushNote.pictureAllowed(address)) return null
        val link = runCatching { URL(address).openConnection() as HttpURLConnection }.getOrNull() ?: return null
        return try {
            link.connectTimeout = 5000
            link.readTimeout = 5000
            link.instanceFollowRedirects = false
            if (link.responseCode != 200 || link.contentType?.startsWith("image/") != true) null
            else link.inputStream.use { stream ->
                val out = java.io.ByteArrayOutputStream()
                val part = ByteArray(16_384)
                while (out.size() < 2_000_000) { val n = stream.read(part); if (n < 0) break; out.write(part, 0, n) }
                out.toByteArray().takeIf { it.size in 100 until 2_000_000 }
            }
        } catch (e: Exception) { null } finally { link.disconnect() }
    }

    /** The picture as a circle; `full`: with the margin Android cuts away by itself. */
    private fun round(data: ByteArray, full: Boolean): Bitmap? = runCatching {
        val size = 192
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
        val shortest = minOf(bounds.outWidth, bounds.outHeight)
        if (shortest <= 0) return null
        var step = 1
        while (shortest / (step * 2) >= size) step *= 2
        val from = BitmapFactory.decodeByteArray(data, 0, data.size, BitmapFactory.Options().apply { inSampleSize = step }) ?: return null
        val side = minOf(from.width, from.height)
        val left = (from.width - side) / 2; val top = (from.height - side) / 2
        val part = Rect(left, top, left + side, top + side)
        val square = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        Canvas(square).drawBitmap(from, part, Rect(0, 0, size, size), Paint(Paint.FILTER_BITMAP_FLAG))
        val whole = if (full) size * 3 / 2 else size
        val out = Bitmap.createBitmap(whole, whole, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        if (full) {
            canvas.drawBitmap(square, null, Rect(0, 0, whole, whole), Paint(Paint.FILTER_BITMAP_FLAG))
            canvas.drawBitmap(square, (whole - size) / 2f, (whole - size) / 2f, null)
        } else {
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = BitmapShader(square, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP) }
            canvas.drawCircle(size / 2f, size / 2f, size / 2f, paint)
        }
        out
    }.getOrNull()
}
