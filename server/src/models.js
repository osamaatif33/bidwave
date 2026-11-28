const mongoose = require('mongoose');
const { Schema } = mongoose;

const User = mongoose.model('User', new Schema({
  name: { type: String, required: true, trim: true, maxlength: 30 },
  email: { type: String, required: true, unique: true, lowercase: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['user', 'admin'], default: 'user' },
  color: { type: String, default: '#7c3aed' },
  isBot: { type: Boolean, default: false },
}, { timestamps: true }));

const Auction = mongoose.model('Auction', new Schema({
  title: { type: String, required: true, maxlength: 60 },
  description: { type: String, default: '', maxlength: 300 },
  emoji: { type: String, default: '🎁' },
  hue: { type: Number, default: 260 },
  startPrice: { type: Number, required: true, min: 1 },
  minIncrement: { type: Number, default: 5, min: 1 },
  currentBid: { type: Number, default: 0 },
  bidCount: { type: Number, default: 0 },
  highBidder: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  highBidderName: { type: String, default: '' },
  endsAt: { type: Date, required: true },
  status: { type: String, enum: ['live', 'ended'], default: 'live', index: true },
  winnerName: { type: String, default: '' },
  demo: { type: Boolean, default: false },
}, { timestamps: true }));

const Bid = mongoose.model('Bid', new Schema({
  auction: { type: Schema.Types.ObjectId, ref: 'Auction', index: true, required: true },
  user: { type: Schema.Types.ObjectId, ref: 'User' },
  userName: String,
  color: String,
  amount: { type: Number, required: true },
}, { timestamps: { createdAt: true, updatedAt: false } }));

module.exports = { User, Auction, Bid };
