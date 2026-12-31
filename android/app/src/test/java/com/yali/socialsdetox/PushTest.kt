package com.yali.socialsdetox

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.Base64

/** Opening Instagram's notifications and finding their chats: the same cases as the iPhone app's tests/push/main.swift. */
class PushTest {
    private val vectors = JSONObject(File("../../tests/push/vectors.json").readText())
    private fun keys(o: JSONObject) = PushKeys(PushCrypto.bytes(o.getString("secret")), PushCrypto.bytes(o.getString("public")), PushCrypto.bytes(o.getString("auth")))
    private fun open(w: JSONObject, keys: PushKeys) = String(PushCrypto.open(Base64.getDecoder().decode(w.getString("b")), w.getString("e"),
        "salt=" + w.optString("s"), "keyid=p256dh;dh=" + w.optString("k") + ";p256ecdsa=BAxx", keys))
    private fun fails(work: () -> Unit) = assertTrue(runCatching(work).isFailure)
    private fun note(json: String) = PushNote.read(json.toByteArray())!!

    @Test fun opens() {
        val phone = keys(vectors)
        val cases = vectors.getJSONArray("cases")
        assertTrue(cases.length() >= 4)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            assertEquals(c.getString("name"), c.getString("text"), open(c.getJSONObject("w"), phone))
            fails { open(c.getJSONObject("w"), PushKeys.make()) }
        }
        val rfc = vectors.getJSONObject("rfc")
        assertEquals(rfc.getString("text"), open(rfc.getJSONObject("w"), keys(rfc)))
        fails { PushCrypto.open(ByteArray(3), "aes128gcm", "", "", phone) }
        fails { PushCrypto.open(ByteArray(40), "aesgcm", "", "", phone) }
        fails { PushCrypto.open(ByteArray(40), "", "", "", phone) }
    }

    @Test fun makesKeys() {
        repeat(300) { val k = PushKeys.make(); assertEquals(32, k.secret.size); assertEquals(65, k.public.size); assertEquals(16, k.auth.size) }
        val k = PushKeys.make()
        assertArrayEquals(k.public, PushCrypto.bytes(PushCrypto.text(k.public)))
    }

    @Test fun reads() {
        val first = note(vectors.getJSONArray("cases").getJSONObject(0).getString("text"))
        assertTrue(first.isMessage)
        assertEquals("maya", first.sender); assertEquals("שלום! are we on? 🙂", first.words); assertNull(first.under)
        assertEquals("https://www.instagram.com/direct/t/17842000000000001/", first.url)
        assertEquals(listOf("17842000000000001"), first.hint.links)
        for (secret in listOf("maya", "שלום", "17842000000000001")) assertFalse(first.shape.contains(secret))

        val group = note("""{"type":"direct_v2_message","message":"maya: hi","t":"Trip","n":"mid.${'$'}abc","params":{"f":"99","ts":"1","cc":"2"}}""")
        assertEquals(listOf("Trip", "maya: hi", "chat-99", "https://www.instagram.com/direct/inbox/"), listOf(group.title, group.body, group.thread, group.url))
        assertEquals(listOf("maya", "hi", "Trip", "99"), listOf(group.sender, group.words, group.under, group.hint.number))
        val own = note("""{"message":"maya: hi: there","t":"maya","href":"/direct/t/5/"}""")
        assertEquals(listOf("maya", "hi: there", null, "https://www.instagram.com/direct/t/5/"), listOf(own.sender, own.words, own.under, own.url))
        val photo = note("""{"type":"direct_v2_message","message":"maya sent you a photo.","href":"instagram://direct_v2?id=340282366841710300949128&x=1"}""")
        assertEquals(listOf("Instagram", "maya sent you a photo.", "https://www.instagram.com/direct/t/340282366841710300949128/"), listOf(photo.title, photo.body, photo.url))
        assertEquals(listOf("340282366841710300949128"), photo.hint.links); assertEquals(emptyList<String>(), photo.hint.names)
        val several = note("""{"type":"direct","message":"[me_too] maya: hi"}""")
        assertEquals(listOf("maya", "hi"), listOf(several.title, several.body))
        val like = note("""{"type":"like","message":"leo liked your photo.","href":"https://www.instagram.com/p/ABC/"}""")
        assertFalse(like.isMessage); assertEquals("https://www.instagram.com/p/ABC/", like.url)
        for (bad in listOf("https://example.com/direct/t/1/", "https://notinstagram.com/direct/t/1/", "javascript:alert(1)", "http://www.instagram.com/direct/t/1/", "//evil.com/direct/t/1/")) {
            assertEquals(bad, "https://www.instagram.com/direct/inbox/", note(JSONObject().put("type", "direct").put("message", "a: b").put("href", bad).toString()).url)
        }
        assertEquals("New message", note("""{"message":"","type":"direct"}""").body)
        assertNull(PushNote.read("[]".toByteArray())); assertNull(PushNote.read("nope".toByteArray()))
        assertEquals(listOf("123456"), PushNote.numbers("https://www.instagram.com/direct/inbox/?thread_id=123456&x=9999999"))
    }

    private val full = """{"type":"direct_v2_message","message":"maya_c: note: hi","t":"Maya Cohen","ppu":"https://scontent.cdninstagram.com/a/b.jpg?x=1","params":{"f":"99","u":"77","ts":"1","cc":"2"}}"""

    @Test fun whoAndWhere() {
        val full = note(full)
        assertEquals(listOf("maya_c", "note: hi", "Maya Cohen", "77"), listOf(full.sender, full.words, full.under, full.hint.user))
        assertEquals(listOf("Maya Cohen", "maya_c"), full.hint.names)
        assertTrue("picture yes" in full.shape && "cdninstagram" !in full.shape)
        val called = note("""{"type":"direct_v2_message","message":"Maya C: hi","t":"Trip","params":{"aud_gn":"Trip","f":"99","ts":"1","cc":"2"}}""")
        assertEquals(listOf("Maya C", "hi", "Trip", true, listOf("Trip")), listOf(called.sender, called.words, called.under, called.hint.group, called.hint.names))
        assertEquals(full.hint, ChatHint.unpack(full.hint.pack())); assertNull(ChatHint.unpack("")); assertNull(ChatHint.unpack(null))

        // shaped like real ones (names, numbers and text made up)
        val real = note("""{"type":"direct_v2_text","message":"are we still on for tonight","t":"maya_c","n":"0a1b2c","time":1798687360,"params":{"PushNotifID":"abc","a":"https://scontent-x.cdninstagram.com/v/t51/m.jpg?stp=x&oh=1","aud_sn":"me_x","badge":"1","c":"direct_v2_text","cc":"7000000000000000001","f":"104500000000001","ig":"direct_v2?id=340282366841710300949128123456789012345&x=30000000000000000000000000000000000","im":"are we still on for tonight","it":"maya_c","mid":"mid.${'$'}cAAA","s":"10000000077","t_id":"340282366841710300949128123456789012345","ts":"1798687360000","u":"100000001"}}""")
        assertEquals(listOf("maya_c", "are we still on for tonight", null), listOf(real.sender, real.words, real.under))
        assertEquals(listOf("340282366841710300949128123456789012345"), real.hint.links); assertEquals("10000000077", real.hint.user)
        assertEquals(listOf("104500000000001", "340282366841710300949128123456789012345"), real.hint.numbers)
        assertTrue(real.picture.startsWith("https://scontent-x.cdninstagram.com/"))
        assertTrue(PushNote.pictureAllowed(real.picture))
        for (bad in listOf("https://cdninstagram.com.evil.com/a.jpg", "http://a.fbcdn.net/a", "file:///a", "")) assertFalse(bad, PushNote.pictureAllowed(bad))
    }

    @Test fun findsTheChat() {
        val maya = Chat.Person("77", "maya_c", "Maya Cohen"); val leo = Chat.Person("78", "leo", "Leo")
        val made = listOf(Chat(listOf("900001", "340282366841710300949128"), "Trip", true, listOf(maya, leo)),
            Chat(listOf("900002", "340282366841710300949129"), "Maya Cohen", false, listOf(maya)),
            Chat(listOf("900003", "340282366841710300949130"), "leo", false, listOf(leo)))
        val chats = Chat.list(JSONArray(JSONArray(made.map { it.json() }).toString()))   // kept and read again
        fun found(hint: ChatHint) = Chat.match(chats, hint)?.ids?.first()
        assertEquals("900001", found(ChatHint(links = listOf("340282366841710300949128"))))
        assertEquals("900002", found(note(full).hint))
        assertEquals("900003", found(ChatHint(number = "78")))
        assertEquals("900001", found(ChatHint(user = "77", names = listOf("Trip"), group = true)))
        assertEquals("900002", found(ChatHint(names = listOf("Maya_C "))))
        assertNull(found(ChatHint(user = "1", names = listOf("noa")))); assertNull(found(ChatHint()))
        val twins = chats + Chat(listOf("900004"), "Maya Cohen", false, listOf(Chat.Person("79", "maya2", "Maya Cohen")))
        assertNull(Chat.match(twins, ChatHint(names = listOf("Maya Cohen"))))
        assertEquals("https://www.instagram.com/direct/t/900002/", Chat.address("900002")); assertNull(Chat.address("../x")); assertNull(Chat.address(""))
        val look = Chat.list(JSONObject("""{"threads":[{"ids":["1"],"title":"a","group":false,"people":[{"id":"2","name":"a","full":"","picture":""}],"last":{"user":"2","mine":false,"text":"hi","at":1.5}},{"ids":["3"],"title":"b","group":true,"people":[],"last":null}]}""").getJSONArray("threads"))
        assertNotNull(look[0].last); assertEquals("hi", look[0].last!!.text); assertNull(look[1].last); assertTrue(look[1].group)
    }
}
