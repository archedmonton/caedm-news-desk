"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/forms";
import { requireUser } from "@/lib/auth/session";
import { MAX_AVATAR_UPLOAD_BYTES, removeOwnAvatar, setOwnAvatar } from "@/lib/avatars";
import { profilePhotosEnabled } from "@/lib/env";
import { StorageError } from "@/lib/supabase-storage";

const PHOTOS_OFF: ActionState = { error: "Profile photos aren't available yet." };

// Storage problems are for the developer's logs; the person just needs to know to try again.
const fail = (e: unknown): ActionState => {
  if (e instanceof StorageError) {
    console.error("[avatars]", e.message);
    return { error: "Your picture couldn't be saved right now. Please try again in a few minutes." };
  }
  return { error: (e as Error).message };
};

/** The picture always belongs to the signed-in person: the form can't name another account. */
export async function uploadAvatarAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const user = await requireUser("manage_own_account");
    if (!profilePhotosEnabled()) return PHOTOS_OFF;
    const file = fd.get("avatar");
    if (!(file instanceof File) || file.size === 0) return { error: "Choose a picture first." };
    if (file.size > MAX_AVATAR_UPLOAD_BYTES) return { error: "That picture is too large. Please choose one under 2 MB." };
    await setOwnAvatar(user.id, Buffer.from(await file.arrayBuffer()));
    revalidatePath("/", "layout");
    return { ok: true, message: "Your profile picture was updated." };
  } catch (e) {
    return fail(e);
  }
}

export async function removeAvatarAction(_p: ActionState): Promise<ActionState> {
  try {
    const user = await requireUser("manage_own_account");
    if (!profilePhotosEnabled()) return PHOTOS_OFF;
    await removeOwnAvatar(user.id);
    revalidatePath("/", "layout");
    return { ok: true, message: "Your profile picture was removed. Your initials are shown instead." };
  } catch (e) {
    return fail(e);
  }
}
