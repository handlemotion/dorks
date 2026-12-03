-- A Google sign-in is one person's Antigravity entitlement (src/runtime/antigravity.ts): it lives only in its owner's personal
-- workspace. A team's saved sign-in served every member, so it is no longer used anywhere; its sealed copy goes. Teams run Antigravity
-- on a Gemini API key (GEMINI_API_KEY), which stays.
delete from org_secrets
where name = 'ANTIGRAVITY_OAUTH_TOKEN'
  and org_id in (select "id" from "organization" where "personalUserId" is null);
