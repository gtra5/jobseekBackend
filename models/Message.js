/**
 * Message Model
 * A single message inside a conversation.
 */

const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema(
  {
    conversation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      required: true,
      index: true,
    },
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    // Stores ENCRYPTED content (see utils/messageEncryption.js) — a user
    // never writes to this field directly, so it has no trim/maxlength of
    // its own. The real, user-facing 5000-character limit is enforced
    // against the plaintext BEFORE encryption, in chatController.js's
    // sendMessage and chatSocket.js's send_message handler (encrypted +
    // base64-encoded text is meaningfully longer than the original, so a
    // plaintext-sized maxlength here would wrongly reject long-but-legal
    // messages).
    content: {
      type: String,
      required: [true, 'Message content is required'],
    },
    // Which user(s) have read this message.
    readBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    readAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

messageSchema.index({ conversation: 1, createdAt: 1 });

const Message = mongoose.model('Message', messageSchema);

module.exports = Message;
