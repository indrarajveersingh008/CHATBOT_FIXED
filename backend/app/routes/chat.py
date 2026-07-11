import base64
import os
import traceback
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from ..database.db import get_db
from ..models.models import Conversation, Message, UploadedFile
from ..config.settings import settings
from ..utils.file_reader import read_file_content
from ..utils.helpers import is_image_file, guess_image_mime_type
from ..ai.client import ask_ai, generate_conversation_title

router = APIRouter(tags=["chat"])


class ChatRequest(BaseModel):
    message: str
    conversation_id: Optional[int] = None
    model_name: Optional[str] = None
    file_ids: Optional[list[int]] = None


class RetryRequest(BaseModel):
    conversation_id: int
    model_name: Optional[str] = None


class EditRequest(BaseModel):
    conversation_id: int
    message: str
    model_name: Optional[str] = None
    file_ids: Optional[list[int]] = None


def _build_files_context(db: Session, conversation_id: int) -> Optional[str]:
    """Text context pulled from every non-image file visible to this conversation
    (global uploads + ones attached locally), truncated to a safe ceiling."""
    uploaded_files = (
        db.query(UploadedFile)
        .filter(
            (UploadedFile.conversation_id == None) |
            (UploadedFile.conversation_id == conversation_id)
        )
        .all()
    )

    files_context_parts = []
    total_length = 0
    MAX_TOTAL_CHARS = 200000  # Context length ceiling to prevent overflow

    for f_record in uploaded_files:
        if is_image_file(f_record.filename, f_record.content_type):
            continue

        file_path = os.path.join(settings.UPLOAD_DIR, f_record.stored_name)
        content = read_file_content(file_path, f_record.filename)
        part = f"File: {f_record.filename}\nContent:\n{content}\n"

        if total_length + len(part) > MAX_TOTAL_CHARS:
            remaining = MAX_TOTAL_CHARS - total_length
            if remaining > 100:
                files_context_parts.append(part[:remaining] + "\n[Context limit reached, remaining file content omitted...]")
            break

        files_context_parts.append(part)
        total_length += len(part)

    return "\n\n".join(files_context_parts) if files_context_parts else None


def _build_attached_images(db_files: list[UploadedFile]) -> list[dict]:
    """Base64-encode any image files so they can be sent to a vision model."""
    attached_images = []
    image_files = [f for f in db_files if is_image_file(f.filename, f.content_type)]

    for img_file in image_files:
        file_path = os.path.join(settings.UPLOAD_DIR, img_file.stored_name)
        if not os.path.exists(file_path):
            continue
        try:
            with open(file_path, "rb") as image_file:
                encoded_string = base64.b64encode(image_file.read()).decode("utf-8")
                attached_images.append({
                    "content_type": guess_image_mime_type(img_file.filename, img_file.content_type),
                    "base64_data": encoded_string
                })
        except Exception as e:
            print(f"Error encoding image {img_file.filename}: {e}")

    return attached_images


def _generate_and_save_reply(
    db: Session,
    conversation: Conversation,
    message_text: str,
    history: list[dict],
    db_files: list[UploadedFile],
    requested_model: str,
) -> Message:
    """Shared by /chat, /chat/retry, and /chat/edit: build context, call the
    model, persist the bot's reply, and return the saved Message row."""
    files_context = _build_files_context(db, conversation.id)
    attached_images = _build_attached_images(db_files)

    if attached_images and requested_model not in settings.VISION_CAPABLE_MODELS:
        print(f"Auto-switching to vision model for image analysis (was: {requested_model})")
        requested_model = settings.DEFAULT_VISION_MODEL

    reply_text = ask_ai(message_text, history, files_context, requested_model, attached_images=attached_images)

    bot_msg = Message(conversation_id=conversation.id, sender="bot", content=reply_text)
    db.add(bot_msg)
    db.commit()
    db.refresh(bot_msg)
    return bot_msg


@router.post("/chat")
def chat(request: ChatRequest, db: Session = Depends(get_db)):
    try:
        conversation = None
        if request.conversation_id is not None:
            conversation = (
                db.query(Conversation)
                .filter(Conversation.id == request.conversation_id)
                .first()
            )

        requested_model = request.model_name or settings.MODEL_NAME

        # No conversation yet (first message, or bad id) -> start a new one.
        if conversation is None:
            title = generate_conversation_title(request.message, requested_model)
            conversation = Conversation(title=title)
            db.add(conversation)
            db.commit()
            db.refresh(conversation)

        # History must be captured *before* the new user message is saved,
        # so it isn't duplicated as both "history" and the current turn.
        history = [
            {"sender": m.sender, "content": m.content} for m in conversation.messages
        ]

        user_msg = Message(conversation_id=conversation.id, sender="user", content=request.message)
        db.add(user_msg)
        db.commit()
        db.refresh(user_msg)

        db_files = []
        if request.file_ids:
            db_files = db.query(UploadedFile).filter(UploadedFile.id.in_(request.file_ids)).all()
            for f in db_files:
                f.conversation_id = conversation.id
                f.message_id = user_msg.id
            db.commit()

        bot_msg = _generate_and_save_reply(db, conversation, request.message, history, db_files, requested_model)

        return {
            "reply": bot_msg.content,
            "conversation_id": conversation.id,
            "user_message_id": user_msg.id,
            "bot_message_id": bot_msg.id,
        }

    except Exception as e:
        traceback.print_exc()
        return {
            "reply": "⚠️ Sorry, I couldn't process your request.",
            "error": str(e),
        }


@router.post("/chat/retry")
def retry(request: RetryRequest, db: Session = Depends(get_db)):
    """Regenerate the most recent bot reply in a conversation, without
    creating a new user turn."""
    try:
        conversation = db.query(Conversation).filter(Conversation.id == request.conversation_id).first()
        if not conversation:
            raise HTTPException(status_code=404, detail="Conversation not found")

        messages = list(conversation.messages)
        if not messages:
            raise HTTPException(status_code=400, detail="Nothing to retry yet")

        # Drop the trailing bot reply (if any) so we can regenerate it.
        if messages[-1].sender == "bot":
            db.delete(messages[-1])
            db.commit()
            messages = messages[:-1]

        if not messages or messages[-1].sender != "user":
            raise HTTPException(status_code=400, detail="No user message to retry")

        last_user_msg = messages[-1]
        history = [{"sender": m.sender, "content": m.content} for m in messages[:-1]]

        db_files = db.query(UploadedFile).filter(UploadedFile.message_id == last_user_msg.id).all()
        requested_model = request.model_name or settings.MODEL_NAME

        bot_msg = _generate_and_save_reply(
            db, conversation, last_user_msg.content, history, db_files, requested_model
        )

        return {
            "reply": bot_msg.content,
            "conversation_id": conversation.id,
            "bot_message_id": bot_msg.id,
        }

    except HTTPException:
        raise
    except Exception as e:
        traceback.print_exc()
        return {
            "reply": "⚠️ Sorry, I couldn't process your request.",
            "error": str(e),
        }


@router.put("/chat/edit/{message_id}")
def edit_message(message_id: int, request: EditRequest, db: Session = Depends(get_db)):
    """Edit a previously sent user message: everything from that message
    onward is replaced with the edited text and a freshly generated reply,
    the same way ChatGPT/Claude handle edits."""
    try:
        conversation = db.query(Conversation).filter(Conversation.id == request.conversation_id).first()
        if not conversation:
            raise HTTPException(status_code=404, detail="Conversation not found")

        target = (
            db.query(Message)
            .filter(Message.id == message_id, Message.conversation_id == conversation.id)
            .first()
        )
        if not target or target.sender != "user":
            raise HTTPException(status_code=404, detail="Editable user message not found")

        all_messages = list(conversation.messages)
        history = [{"sender": m.sender, "content": m.content} for m in all_messages if m.id < target.id]

        # Delete the edited message and everything after it, keeping the thread linear.
        for m in all_messages:
            if m.id >= target.id:
                db.delete(m)
        db.commit()

        requested_model = request.model_name or settings.MODEL_NAME

        new_user_msg = Message(conversation_id=conversation.id, sender="user", content=request.message)
        db.add(new_user_msg)
        db.commit()
        db.refresh(new_user_msg)

        db_files = []
        if request.file_ids:
            db_files = db.query(UploadedFile).filter(UploadedFile.id.in_(request.file_ids)).all()
            for f in db_files:
                f.conversation_id = conversation.id
                f.message_id = new_user_msg.id
            db.commit()

        bot_msg = _generate_and_save_reply(
            db, conversation, request.message, history, db_files, requested_model
        )

        return {
            "reply": bot_msg.content,
            "conversation_id": conversation.id,
            "user_message_id": new_user_msg.id,
            "bot_message_id": bot_msg.id,
        }

    except HTTPException:
        raise
    except Exception as e:
        traceback.print_exc()
        return {
            "reply": "⚠️ Sorry, I couldn't process your request.",
            "error": str(e),
        }
