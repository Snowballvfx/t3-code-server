import type { SVGProps } from "react";
import pixieLabsLogoUrl from "../assets/pixie-labs-logo.png";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
      <image href={pixieLabsLogoUrl} width="64" height="64" preserveAspectRatio="xMidYMid meet" />
    </svg>
  );
}
