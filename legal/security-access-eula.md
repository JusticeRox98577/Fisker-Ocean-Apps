# Ocean Live — Security Access Add-On
## End User License Agreement and Assumption of Risk

**Last updated: 2026-12-17**

This agreement ("Agreement") governs your use of the **Security Access** feature of
Ocean Live ("the Feature"). The Feature is separate from the rest of Ocean Live. The rest
of the app only reads data and performs two confirmed actions (clearing stored fault codes
and restarting a module). The Feature is different: it performs UDS **SecurityAccess
(service 0x27)** on vehicle control modules, which unlocks privileged diagnostic access.

By tapping **I Agree** you accept this Agreement. If you do not agree, do not use the
Feature. You may continue to use the rest of Ocean Live without accepting this Agreement.

The author of Ocean Live ("the Author") is exempt from the acceptance step on the Author's
own devices; everyone else must accept this Agreement each time it changes.

### 1. What the Feature does
The Feature requests a security "seed" from a vehicle module, obtains a corresponding "key"
from an access-controlled signing service, and sends that key back to the module to unlock
SecurityAccess. Unlocking SecurityAccess can enable further privileged operations on the
module.

### 2. You must own or be authorized for the vehicle
You may use the Feature **only** on a vehicle that you own, or that you are **explicitly and
lawfully authorized** by the owner to service. You must have an account issued to you by the
Author, and you may use it only for the vehicle identification number(s) (VIN) assigned to
that account. Using the Feature on any other vehicle is prohibited.

### 3. Safety
SecurityAccess touches safety-relevant vehicle systems. You agree to use the Feature **only**
when the vehicle is parked, in Park, switched off where applicable, unplugged from charging,
with climate control off, and in a safe location. You will not use the Feature while the
vehicle is moving, charging, or occupied by anyone relying on it. **You are solely responsible
for the vehicle's condition and for anyone's safety around it.**

### 4. Assumption of risk
Modifying or unlocking vehicle modules can damage the vehicle, affect its safety systems,
void warranties, violate the terms of your vehicle or its software, and may be regulated or
restricted where you live. **You assume all risk.** You are responsible for determining
whether your use is lawful in your jurisdiction and for complying with all applicable laws,
regulations, and agreements.

### 5. No warranty
The Feature and the signing service are provided **"AS IS" and "AS AVAILABLE," without
warranty of any kind**, express or implied, including merchantability, fitness for a
particular purpose, and non-infringement. The Author does not warrant that the Feature will
be accurate, reliable, available, or safe for any particular vehicle or purpose.

### 6. Limitation of liability
To the maximum extent permitted by law, **the Author is not liable** for any damages
whatsoever — including damage to the vehicle, property damage, personal injury, death,
economic loss, loss of data, or any direct, indirect, incidental, special, consequential, or
punitive damages — arising out of or relating to your use of or inability to use the Feature,
even if advised of the possibility of such damages.

### 7. Indemnification
You agree to indemnify, defend, and hold harmless the Author from and against any claims,
liabilities, damages, losses, and expenses (including reasonable legal fees) arising out of
or related to your use of the Feature, your violation of this Agreement, or your violation of
any law or the rights of any third party.

### 8. Access control and revocation
Access to the signing service is granted by the Author on a per-account, per-VIN basis and
may be **changed, limited, or revoked at any time, for any reason, without notice.** Every
request is logged (account, VIN, module, level, timestamp). Sharing, exporting, or attempting
to extract keys or bypass these controls terminates your access and may be unlawful.

### 9. Not affiliated with the vehicle manufacturer
Ocean Live and the Feature are independent, owner-made software. They are **not** produced,
endorsed by, or affiliated with the vehicle's manufacturer or any successor. All trademarks
belong to their respective owners.

### 10. Changes
The Author may update this Agreement. Continued use after a change requires accepting the new
version.

---

*If any part of this Agreement is held unenforceable, the rest remains in effect. This
Agreement does not limit any liability that cannot be limited under applicable law.*
