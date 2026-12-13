-- A SuperNova proves it is the car (src/box.ts): each box's device key (Ed25519 public key), registered in
-- /admin when the box is made. pair/start must be signed with it, and so must check-ins once it is set;
-- the last signed times stop a captured request being sent again.
CREATE TABLE box_keys (
  uid TEXT PRIMARY KEY,
  pub TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  checkin_t INTEGER NOT NULL DEFAULT 0,
  pair_t INTEGER NOT NULL DEFAULT 0
);
