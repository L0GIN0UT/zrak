//! Cursor sets in the product's style, tinted by the wallpaper colour. One pipeline: a set gives
//! frames per role, the writer turns them into `.cur` / `.ani` files, Windows loads those and uses
//! them for the session.

#[cfg(any(test, feature = "spike"))]
pub mod check;
pub mod commands;
mod file;
mod imported;
mod pack;
mod parse;
mod raster;
mod sets;
pub mod sync;
mod win;
