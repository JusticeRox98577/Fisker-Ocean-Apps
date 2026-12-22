package com.justicemw.oceanlive

import android.content.SharedPreferences
import com.justicemw.oceanlive.car.CarModel
import com.justicemw.oceanlive.car.Settings
import com.justicemw.oceanlive.ui.parseDecimal
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.lang.reflect.Proxy

class SettingsTest {
    /** Saved settings with only [values]; everything else answers its default. */
    private fun prefs(values: Map<String, Any>) = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(SharedPreferences::class.java)) { _, _, args ->
        values[args!![0] as String] ?: args[1]
    } as SharedPreferences

    @Test fun batterySizeComesBackAsTyped() {
        val s = Settings.load(prefs(mapOf("model" to "Custom", "custom_kwh" to 75.3f)))
        assertEquals(CarModel.Custom, s.model)
        assertEquals("75.3", s.customKwh.toString())
        assertEquals(106.5, Settings.load(prefs(emptyMap())).customKwh, 0.0)
    }

    @Test fun decimalCommaAndPoint() {
        assertEquals(71.5, parseDecimal("71,5")!!, 0.0)
        assertEquals(71.5, parseDecimal("71.5")!!, 0.0)
        assertNull(parseDecimal("71,5 kWh"))
        assertNull(parseDecimal(""))
    }
}
