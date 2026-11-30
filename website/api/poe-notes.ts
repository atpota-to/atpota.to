// Vercel Function (Node.js runtime, Web handlers): Poe's notes about the signed-in visitor,
// for the settings page (server/notes.ts).
//   GET    /api/poe-notes            -> { notes: [{ index, text, heldBack }] }
//   DELETE /api/poe-notes?note=<n>   -> { notes, published }, once that note is gone
//   anything else                    -> 405
// Both need a to.atpota.poe.forget token, never a chat token.
// Local imports end in ".js": Vercel runs the compiled files as native ESM.

import { createNotesHandlers } from '../server/notes.js';

const notes = createNotesHandlers();

export function GET(request: Request): Promise<Response> {
  return notes.GET(request);
}

export function DELETE(request: Request): Promise<Response> {
  return notes.DELETE(request);
}

export function HEAD(request: Request): Promise<Response> {
  return notes.methodNotAllowed(request);
}

export function POST(request: Request): Promise<Response> {
  return notes.methodNotAllowed(request);
}

export function PUT(request: Request): Promise<Response> {
  return notes.methodNotAllowed(request);
}

export function PATCH(request: Request): Promise<Response> {
  return notes.methodNotAllowed(request);
}

export function OPTIONS(request: Request): Promise<Response> {
  return notes.methodNotAllowed(request);
}
