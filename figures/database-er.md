# Database ER Diagram

The diagram shows declared foreign keys. `PROMPT_TRASH.user_id` and `prompt_id` are logical references only; the model does not define foreign-key constraints for them.

```mermaid
erDiagram
    USERS {
        varchar id PK
        varchar email UK
        varchar name
        varchar password_hash
        varchar role
        varchar status
        varchar approved_by FK "nullable, users.id"
        datetime approved_at
        datetime created_at
        datetime updated_at
    }

    USER_REQUESTS {
        varchar id PK
        varchar email UK
        varchar name
        varchar password_hash "nullable"
        text reason
        varchar status
        varchar reviewed_by FK "nullable, users.id"
        datetime reviewed_at
        text review_note
        datetime created_at
    }

    PROMPTS {
        varchar id PK
        varchar user_id FK
        varchar title
        text content
        varchar category
        text tags
        boolean is_favorite
        datetime created_at
        datetime updated_at
        datetime deleted_at
    }

    PROMPT_TRASH {
        int id PK
        varchar prompt_id "logical reference, no FK"
        varchar user_id "logical owner, no FK"
        varchar title
        text content
        varchar category
        text tags
        boolean is_favorite
        datetime prompt_created_at
        datetime prompt_updated_at
        varchar delete_reason
        datetime deleted_at
    }

    USER_SETTINGS {
        int id PK
        varchar user_id FK "unique"
        varchar theme
        varchar sidebar_behavior
        varchar hotkey_key
        boolean hotkey_alt
        boolean hotkey_ctrl
        boolean hotkey_shift
        boolean hotkey_meta
        text blacklist
        boolean enable_floating_ball
        boolean enable_sync
        datetime created_at
        datetime updated_at
    }

    USERS ||--o{ PROMPTS : owns
    USERS ||--o| USER_SETTINGS : has
    USERS o|--o{ USERS : approves
    USERS o|--o{ USER_REQUESTS : reviews
```
