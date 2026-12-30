package org.vuegodot.android

import org.junit.Assert.assertEquals
import org.junit.Test

class PushMessageTest {
    @Test
    fun `leaves out what Firebase adds for itself`() {
        val values = mapOf(
            "google.message_id" to "1", "gcm.n.e" to "1", "from" to "2", "collapse_key" to "3",
            "body" to "{}", "fromUser" to "4",
        )
        assertEquals(mapOf("body" to "{}", "fromUser" to "4"), PushMessage.userData(values))
    }
}
