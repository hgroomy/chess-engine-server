// Self-contained ES Module wrapper for Deno / Supabase Edge Functions / Node ESM
// Imports ./engine.js side-effect which populates globalThis.ChessCore
import './engine.js';

const core = globalThis.ChessCore;
if (!core) {
  throw new Error('ChessCore failed to initialize');
}

export const {
  WHITE,
  BLACK,
  EMPTY,
  PAWN,
  KNIGHT,
  BISHOP,
  ROOK,
  QUEEN,
  KING,
  PIECE_CHAR,
  CHAR_PIECE,
  PIECE_VAL,
  OPENING_BOOK,
  DIFFICULTY_LEVELS,
  getDifficultyLevel,
  classifyMove,
  packMove,
  mFrom,
  mTo,
  mCap,
  mPromo,
  mEP,
  mCastle,
  sqToAlg,
  algToSq,
  moveToUCI,
  Board,
  Engine
} = core;

export default core;
