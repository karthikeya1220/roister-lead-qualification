import { signUploadToken } from "@roister/shared";
import { NextResponse } from "next/server";

export async function POST() {
  const secret = process.env.UPLOAD_SIGNING_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: "UPLOAD_SIGNING_SECRET is not configured" },
      { status: 500 }
    );
  }
  const token = signUploadToken(secret, 300);
  return NextResponse.json({ token });
}
