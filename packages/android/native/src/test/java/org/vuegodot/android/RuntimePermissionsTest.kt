package org.vuegodot.android

import org.junit.Assert.assertEquals
import org.junit.Test

class RuntimePermissionsTest {
    private fun state(granted: Boolean = false, mayExplain: Boolean = false, refusedBefore: Boolean = false) =
        RuntimePermissions.stateOf(granted, mayExplain, refusedBefore)

    @Test
    fun onlyTheLastRefusalIsFinal() {
        assertEquals("prompt", state())
        assertEquals("prompt", state(mayExplain = true, refusedBefore = true))
        assertEquals("denied", state(refusedBefore = true))
        assertEquals("granted", state(granted = true, refusedBefore = true))
    }
}
