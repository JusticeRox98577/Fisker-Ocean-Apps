package com.justicemw.oceanlive

import com.justicemw.oceanlive.car.AccountInfo
import com.justicemw.oceanlive.car.AccountState
import com.justicemw.oceanlive.car.Accounts
import com.justicemw.oceanlive.car.Ask
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AccountsTest {
    @Test fun accountReadsTheServerReply() {
        val a = AccountInfo.from(JSONObject("""{"id":"8baae128","email":"owner@example.com","name":null,"created":"2026-11-14T04:34:49Z","providers":["email","google"]}"""))
        assertEquals("8baae128", a.id)
        assertEquals("owner@example.com", a.email)
        assertNull(a.name)
        assertEquals(listOf("email", "google"), a.providers)
    }

    @Test fun savedCopyRoundTrips() {
        val a = AccountInfo("id-1", null, "Justice", listOf("apple"))
        assertEquals(a, AccountInfo.from(JSONObject(a.toJson())))
    }

    @Test fun signInReplyNeedsATokenAndAnAccount() {
        val ok = AccountState.from(JSONObject("""{"token":"t-1","account":{"id":"8baae128","email":"owner@example.com"}}"""))
        assertEquals("t-1", ok?.token)
        assertEquals("8baae128", ok?.account?.id)
        // Anything else is a failed sign-in, never a crash or a half-saved session.
        assertNull(AccountState.from(JSONObject()))
        assertNull(AccountState.from(JSONObject("""{"token":"t-1"}""")))
        assertNull(AccountState.from(JSONObject("""{"token":"t-1","account":{}}""")))
        assertNull(AccountState.from(JSONObject("""{"token":"t-1","account":"8baae128"}""")))
        assertNull(AccountState.from(JSONObject("""{"token":null,"account":{"id":"8baae128"}}""")))
    }

    @Test fun unreadableAccountReplyIsNoAccount() {
        assertEquals("8baae128", AccountInfo.orNull(JSONObject("""{"id":"8baae128"}"""))?.id)
        assertNull(AccountInfo.orNull(JSONObject()))
        assertNull(AccountInfo.orNull(JSONObject("""{"id":"8baae128","providers":[null]}""")))
    }

    @Test fun deletingWithAnEndedSessionIsNotSuccess() {
        assertNull(Accounts.deleteError(200))
        assertEquals(R.string.account_error_not_deleted, Accounts.deleteError(401))
        assertEquals(R.string.account_error_failed, Accounts.deleteError(500))
    }

    @Test fun aRefusedSignInSaysWhy() {
        assertEquals(R.string.account_error_code, Accounts.signInError("wrong_code"))
        assertEquals(R.string.account_error_limit, Accounts.signInError("rate_limited"))
        assertEquals(R.string.account_error_email_code, Accounts.signInError("email_code_required"))
        assertEquals(R.string.account_error_failed, Accounts.signInError(null))
    }

    @Test fun expiredSessionAsksToSignInAgain() {
        assertEquals(R.string.ask_error_signin, Ask.errorMessage(401, "signin_required"))
    }
}
