/**
 * Remotion CLI entry point.
 *
 * The CLI passes this file as the entry point; we register the root component
 * that declares all Compositions.
 */
import { registerRoot } from "remotion";
import { RemotionRoot } from "./Root";

registerRoot(RemotionRoot);