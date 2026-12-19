/** Shared facts for the Privacy and Terms pages and the sign-up age check. */

/** The day the current Privacy page and Terms took effect. */
export const LEGAL_EFFECTIVE_DATE = 'December 19, 2026';

/** Where questions about privacy and the terms go (the owner's own inbox). */
export const CONTACT_EMAIL = 'thrive.safespace@gmail.com';

/** The youngest age an account is for. */
export const MIN_AGE = 16;

/** The words next to the sign-up checkbox, and what is said when it isn't ticked. */
export const AGE_CHECK_LABEL = `I'm ${MIN_AGE} or older and I agree to the`;
export const AGE_CHECK_ERROR = `Thrive accounts are for people ${MIN_AGE} and over.`;

/** Set on this device once the box has been ticked and used, so it never has to be shown here again. */
const AGE_OK_KEY = 'thrive.ageConfirmed';
export function ageAlreadyConfirmed(): boolean {
  try {
    return localStorage.getItem(AGE_OK_KEY) === '1';
  } catch {
    return false;
  }
}
export function rememberAgeConfirmed(): void {
  try {
    localStorage.setItem(AGE_OK_KEY, '1');
  } catch {
    /* it will simply be asked again */
  }
}
