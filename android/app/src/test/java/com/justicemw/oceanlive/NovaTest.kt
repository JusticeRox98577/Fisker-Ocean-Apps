package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.NovaCommands
import com.justicemw.oceanlive.car.NovaPhone
import com.justicemw.oceanlive.ui.pollDelay
import org.bouncycastle.math.ec.rfc8032.Ed25519
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.json.JSONObject
import org.junit.Test
import java.security.InvalidKeyException
import java.security.KeyStoreException
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException

class NovaTest {
    private val seed = NovaCommands.unhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")

    @Test fun publicKeyIsStandardEd25519() {
        // RFC 8032 test 1: the same key the car's novacmd tests use
        assertEquals("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", NovaCommands.hex(NovaCommands.publicKey(seed)))
    }

    @Test fun commandLayoutMatchesTheCar() {
        val uid = ByteArray(12) { (it + 1).toByte() }
        val c = NovaCommands.build(seed, uid, 2, NovaCommands.UNLOCK, 380_000_123L, 1_795_000_000L)
        assertEquals(104, c.size)
        assertEquals("4e56434d", NovaCommands.hex(c.copyOfRange(0, 4))) // "NVCM"
        assertEquals(1, c[4].toInt())
        assertEquals(NovaCommands.UNLOCK, c[5].toInt())
        assertArrayEquals(uid, c.copyOfRange(8, 20))
        fun u32(o: Int) = (0..3).sumOf { ((c[o + it].toLong() and 0xFF) shl (8 * it)) }
        assertEquals(380_000_123L, u32(20))
        assertEquals(1_795_000_000L, u32(24))
        assertEquals(1_795_000_000L + NovaCommands.LIFE_S, u32(28))
        assertEquals(2, c[32].toInt())
        assertTrue(Ed25519.verify(c, 40, NovaCommands.publicKey(seed), 0, c, 0, 40))
    }

    @Test fun pollingSlowsDownAfterFailures() {
        assertEquals(15_000L, pollDelay(15_000, 300_000, failures = 0))
        assertEquals(30_000L, pollDelay(15_000, 300_000, failures = 1))
        assertEquals(240_000L, pollDelay(15_000, 300_000, failures = 4))
        assertEquals(300_000L, pollDelay(15_000, 300_000, failures = 5))
        assertEquals(30_000L, pollDelay(2_000, 30_000, failures = 10_000))
    }

    @Test fun countersOnlyGoUp() {
        val a = NovaCommands.counter(1_795_000_000L, 0)
        assertEquals((1_795_000_000L - 1_700_000_000L) * 4, a)
        assertEquals(a + 1, NovaCommands.counter(1_795_000_000L, a))
        assertTrue(NovaCommands.counter(1_795_000_100L, a + 1) > a + 1)
    }

    @Test fun aCounterFromAWrongClockIsDropped() {
        val a = NovaCommands.counter(1_795_000_000L, 0)
        // made while the phone's clock was a year ahead: using it would shut the car's other phones out for a year
        assertEquals(a, NovaCommands.counter(1_795_000_000L, a + 4L * 365 * 86_400))
        assertEquals(a + 1001, NovaCommands.counter(1_795_000_000L, a + 1000)) // a little ahead is fine
        assertEquals(a, NovaCommands.counter(1_795_000_000L, a + 1001)) // the car refuses one further ahead than 1000
    }

    @Test fun unpairIsSignedByThisPhone() {
        val sig = NovaCommands.unpairSig(seed, "0102030405060708090a0b0c", 1_795_000_000L)
        val text = "nova-unpair:0102030405060708090a0b0c:1795000000".toByteArray()
        assertTrue(Ed25519.verify(sig, 0, NovaCommands.publicKey(seed), 0, text, 0, text.size))
        // a status signature can't be used to unpair
        assertFalse(NovaCommands.statusSig(seed, "0102030405060708090a0b0c", 1_795_000_000L).contentEquals(sig))
    }

    @Test fun checkCodeIsTheOneTheCarShows() {
        // the same example as the car's BoxApiTest.checkCodeIsTheOneThePhoneShows
        val pub = NovaCommands.publicKey(seed)
        assertEquals("6D9V-3TQR-2NEQ", NovaCommands.checkCode("ABCDEFGH", pub))
        val other = pub.copyOf().also { it[31] = (it[31] + 1).toByte() }
        assertNotEquals("6D9V-3TQR-2NEQ", NovaCommands.checkCode("ABCDEFGH", other))
        assertNotEquals("6D9V-3TQR-2NEQ", NovaCommands.checkCode("ABCDEFGJ", pub))
    }

    @Test fun onlyALostKeyEndsThePairing() {
        assertTrue(NovaCommands.keyIsLost(AEADBadTagException()))
        assertTrue(NovaCommands.keyIsLost(IllegalArgumentException("bad base64")))
        // the Keystore is busy or restarting: the pairing stays
        assertFalse(NovaCommands.keyIsLost(KeyStoreException("busy")))
        assertFalse(NovaCommands.keyIsLost(InvalidKeyException("busy")))
        assertFalse(NovaCommands.keyIsLost(UnrecoverableKeyException("busy")))
    }

    @Test fun statusReadsTheCarsCheckIn() {
        val s = NovaPhone.Status.parse(JSONObject("""
            {"box":{"uid":"0102030405060708090a0b0c","last_seen":1795000000000,"fw":3,"lat":45.5,"lon":-73.6,"fix":1,
              "rsrp":-97,"gear":1,"speed":0,"ignition":0,"v12":12610,"phones":2},
             "commands":[{"action":1,"counter":40,"created_at":1795000100000,"result":null},
                         {"action":3,"counter":39,"created_at":1795000000000,"result":1}]}
        """))
        assertEquals(12610, s.v12mV)
        assertEquals(1, s.gear)
        assertEquals(45.5, s.lat!!, 0.0)
        assertEquals(2, s.phones)
        assertEquals(2, s.commands.size)
        assertNull(s.lastResult) // the newest isn't acted on yet
        assertEquals(1, s.commands[1].result)
    }

    @Test fun onlineAllowsForHowOftenTheBoxChecksIn() {
        val t = 1_795_000_000_000L
        val min = 60_000L
        fun box(fields: String) = NovaPhone.Status.parse(JSONObject("""{"box":{"last_seen":$t,$fields},"commands":[]}"""))
        // A Harbor with the car on: every minute.
        val on = box(""""ignition":1""")
        assertTrue(on.online(t + min))
        assertFalse(on.online(t + 5 * min))
        // Parked: every 15 minutes.
        val parked = box(""""ignition":0""")
        assertTrue(parked.online(t + 16 * min))
        assertFalse(parked.online(t + 60 * min))
        // A Buoy: every 15 minutes with the car awake, every 4 hours parked (every hour and every 6 when it saves data).
        val awake = box(""""kind":"light","state":2,"ignition":1""")
        assertTrue(awake.online(t + 61 * min))
        assertFalse(awake.online(t + 70 * min))
        val asleep = box(""""kind":"light","state":1""")
        assertTrue(asleep.online(t + (6 * 60 + 15) * min))
        assertFalse(asleep.online(t + 7 * 60 * min)) // the iPhone says so at the same time
    }

    @Test fun statusBeforeTheFirstCheckIn() {
        val s = NovaPhone.Status.parse(JSONObject("""{"box":null,"commands":[]}"""))
        assertEquals(0L, s.lastSeen)
        assertNull(s.lat)
        assertFalse(s.online())
    }

    @Test fun statusKnowsANovaLight() {
        val s = NovaPhone.Status.parse(JSONObject("""
            {"box":{"kind":"light","last_seen":1795000000000,"v12":12100,"state":3,"budget_kb":41,"alerts":1,"gear":0,"speed":0},
             "commands":[]}
        """))
        assertTrue(s.isLight)
        assertEquals(3, s.lightState)
        assertEquals(41, s.dataKb)
        assertTrue(s.lightAlert)
        assertFalse(NovaPhone.Status.parse(JSONObject("""{"box":{"kind":"supernova"},"commands":[]}""")).isLight)
    }

    @Test fun demoIsAParkedNovaLight() {
        val s = NovaPhone.Status.demoLight(1_795_000_000_000L)
        assertTrue(s.isLight)
        assertTrue(s.online(1_795_000_000_000L))
        assertEquals(1, s.lightState)
        assertNull(s.lat)
        assertTrue(s.commands.isEmpty())
    }

    @Test fun codesAreCleanedLikeTheServer() {
        // the server keeps only A-Z and 0-9 after upper-casing; the phone must send and poll the same code
        assertEquals("ABCDEFGH", NovaPhone.cleanCode(" abcd-efgh "))
        assertEquals("ABCDEFGH", NovaPhone.cleanCode("AB CD#EF?GH&"))
        assertEquals("BCD2345", NovaPhone.cleanCode("ÄBCD 2345")) // non-ASCII letters dropped, as the server does
        assertEquals("", NovaPhone.cleanCode("-- --"))
    }
}
