---
"@dorks/mobile": patch
---

iPhone notifications now cover all worker chats

Workers started without a repository, opened directly under a coordinator, or left under an archived coordinator now send iPhone notifications when a turn finishes. The cloud service also checks Expo push receipts every minute so delivery errors are logged and stale device tokens are removed.
