/**
 * A text without the characters that no browser draws: they can stand between those of a value.
 * Everything here that needs this calls it from this file, so that the shared one that masking
 * gets can take its place.
 */
export const visible = (text: string): string => text.replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, "")
