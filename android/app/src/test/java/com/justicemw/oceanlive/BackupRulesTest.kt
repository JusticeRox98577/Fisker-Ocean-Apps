package com.justicemw.oceanlive

import org.junit.Assert.assertEquals
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/** Nothing the app stores (VIN, history, ABRP token, phone key) may leave in a backup or a phone-to-phone copy. */
class BackupRulesTest {
    private val everything = setOf("root", "file", "database", "sharedpref", "external").associateWith { "." }

    private fun root(name: String): Element =
        DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File("src/main/res/xml/$name.xml")).documentElement

    private fun excluded(section: Element): Map<String, String> {
        assertEquals("nothing is included again", 0, section.getElementsByTagName("include").length)
        val rules = section.getElementsByTagName("exclude")
        return (0 until rules.length).map { rules.item(it) as Element }.associate { it.getAttribute("domain") to it.getAttribute("path") }
    }

    @Test fun android12AndNewer() {
        val rules = root("data_extraction_rules")
        for (section in listOf("cloud-backup", "device-transfer")) {
            assertEquals(section, everything, excluded(rules.getElementsByTagName(section).item(0) as Element))
        }
    }

    @Test fun android11AndOlder() = assertEquals(everything, excluded(root("backup_rules")))
}
