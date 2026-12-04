import type { User } from "npm:@supabase/supabase-js@2.119.2";

// Fingerprint of the bootstrap administrator's verified Google email.
const adminEmailHash =
	"99a42be493abeabc03c117d1a5ecf34fd83818e235b964b4f5d17ad845b7fa56";

export async function isCatalogAdmin(
	user: Pick<
		User,
		"email" | "email_confirmed_at" | "identities" | "is_anonymous"
	>,
): Promise<boolean> {
	const email = user.email?.trim().toLowerCase();
	if (
		!email ||
		!user.email_confirmed_at ||
		user.is_anonymous ||
		!user.identities?.some(
			({ provider, identity_data: identity }) =>
				provider === "google" &&
				typeof identity?.email === "string" &&
				identity.email.trim().toLowerCase() === email &&
				(identity.email_verified === true ||
					identity.email_verified === "true"),
		)
	)
		return false;
	const hash = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(email),
	);
	return (
		Array.from(new Uint8Array(hash), (byte) =>
			byte.toString(16).padStart(2, "0"),
		).join("") === adminEmailHash
	);
}
