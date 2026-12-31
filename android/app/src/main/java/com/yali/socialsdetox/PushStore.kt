package com.yali.socialsdetox

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * What message notifications keep on the phone: the keys, the latest chats, pictures and counts. In
 * the app's own folder that Android leaves out of backups and transfers to a new phone.
 */
object PushStore {
    private fun folder(c: Context) = File(c.noBackupFilesDir, "push")

    @Synchronized
    fun read(c: Context, name: String): ByteArray? = runCatching { File(folder(c), name).takeIf { it.exists() }?.readBytes() }.getOrNull()

    @Synchronized
    fun write(c: Context, name: String, data: ByteArray) {
        runCatching {
            val folder = folder(c).apply { mkdirs() }
            val part = File(folder, "$name.part")
            part.writeBytes(data)
            part.renameTo(File(folder, name))
        }
    }

    @Synchronized
    fun remove(c: Context, name: String) { File(folder(c), name).delete() }

    @Synchronized
    fun wipe(c: Context) { folder(c).deleteRecursively() }

    private fun json(c: Context, name: String): JSONObject = runCatching { JSONObject(String(read(c, name)!!)) }.getOrDefault(JSONObject())

    // MARK: - Keys

    fun keys(c: Context): PushKeys? = runCatching {
        val o = JSONObject(String(read(c, "keys")!!))
        PushKeys(PushCrypto.bytes(o.getString("secret")), PushCrypto.bytes(o.getString("public")), PushCrypto.bytes(o.getString("auth")))
    }.getOrNull()

    fun keysOrNew(c: Context): PushKeys = keys(c) ?: PushKeys.make().also {
        write(c, "keys", JSONObject().put("secret", PushCrypto.text(it.secret)).put("public", PushCrypto.text(it.public))
            .put("auth", PushCrypto.text(it.auth)).toString().toByteArray())
    }

    /** The name of this phone's address at Google, made anew each time the setting is turned on. */
    fun channel(c: Context): String? = read(c, "channel")?.let { String(it) }

    fun channelOrNew(c: Context): String = channel(c) ?: ("wp:" + java.util.UUID.randomUUID()).also { write(c, "channel", it.toByteArray()) }

    // MARK: - Chats, the newest first

    fun chats(c: Context): List<Chat> = Chat.list(json(c, "chats").optJSONArray("chats"))

    fun keep(c: Context, new: List<Chat>) {
        val seen = new.flatMap { it.ids }.toSet()
        val all = (new + chats(c).filter { old -> old.ids.none { it in seen } }).take(80)
        write(c, "chats", JSONObject().put("chats", JSONArray(all.map { it.json() })).toString().toByteArray())
    }

    // MARK: - Pictures, by their address without its changing part

    private fun faceName(address: String) = "face-" + (runCatching { java.net.URI(address).path }.getOrNull() ?: address).hashCode().toUInt().toString(16)

    fun face(c: Context, address: String): ByteArray? = if (address.isEmpty()) null else read(c, faceName(address))

    @Synchronized
    fun keepFace(c: Context, address: String, data: ByteArray) {
        if (data.size > 300_000) return
        write(c, faceName(address), data)
        folder(c).listFiles { f -> f.name.startsWith("face-") }?.sortedByDescending { it.lastModified() }?.drop(40)?.forEach { it.delete() }
    }

    // MARK: - What came in (counts and shapes, never who wrote or what)

    @Synchronized
    fun log(c: Context, kind: String, line: String) {
        val o = json(c, "log")
        val last = o.optJSONArray("last") ?: JSONArray()
        last.put(java.time.Instant.now().toString().take(19) + " " + line)
        while (last.length() > 12) last.remove(0)
        write(c, "log", o.put(kind, o.optInt(kind) + 1).put("last", last).toString().toByteArray())
    }

    fun logLines(c: Context): List<String> {
        val o = json(c, "log")
        val last = o.optJSONArray("last") ?: JSONArray()
        return listOf("came in: messages ${o.optInt("messages")}, others ${o.optInt("others")}, couldn't be opened ${o.optInt("failed")}") +
            (0 until last.length()).map { last.getString(it) }
    }
}
