/**
 * Google OAuth - Initiate platform login
 * GET /api/auth/google
 *
 * Redirects the user to Google OAuth with openid/email/profile scopes.
 * On success Google calls back to /api/auth/google/callback which
 * creates the user account and sets the session cookie.
 */

import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { buildGoogleAuthUrl } from "@/lib/google-oauth";
import { config } from "@/config/index";

export async function GET(req: NextRequest) {
  try {
    const state = randomBytes(16).toString("hex");
    const loginCallbackUri = `${config.app.url}/api/auth/google/callback`;

    // Plain sign-in: no refresh token needed, so no forced consent screen.
    // "online" + "select_account" = pick your account and you're in; Google
    // only re-prompts when it genuinely needs to.
    const googleAuthUrl = buildGoogleAuthUrl({
      scopes: ["openid", "email", "profile"],
      redirectUri: loginCallbackUri,
      state,
      accessType: "online",
      prompt: "select_account",
    });

    const response = NextResponse.redirect(googleAuthUrl);

    // Store state in a short-lived httpOnly cookie to prevent CSRF
    response.cookies.set("oauth_state", state, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 300, // 5 minutes
      path: "/",
    });

    // Optionally store the post-login redirect destination (supports both "next" and "return_to")
    // Only allow relative paths to prevent open redirect attacks
    const reqUrl = new URL(req.url);
    const next = reqUrl.searchParams.get("next") ?? reqUrl.searchParams.get("return_to");
    // Resolved exactly as the callback will: "/\evil.com" starts with "/" but leaves the site
    if (
      next?.startsWith("/") &&
      URL.canParse(next, config.app.url) &&
      new URL(next, config.app.url).origin === new URL(config.app.url).origin
    ) {
      response.cookies.set("oauth_next", next, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        maxAge: 300,
        path: "/",
      });
    }

    return response;
  } catch (error) {
    console.error("[auth/google] Unexpected error:", error);
    return NextResponse.redirect(new URL("/auth/login?error=server_error", req.url));
  }
}
