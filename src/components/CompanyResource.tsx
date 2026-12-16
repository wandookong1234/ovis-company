import { useEffect, useState, type ComponentProps } from "react";
import { protectedResource, ticketUrl } from "../lib/companySession.ts";

export function useResourceUrl(path: string | null, image = false, media = false): string | null {
  const [loaded, setLoaded] = useState<{ path: string; url: string }>();
  useEffect(() => {
    if (!protectedResource(path)) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void (async () => {
      const ticket = await ticketUrl(path, controller.signal, media);
      if (controller.signal.aborted) return;
      if (!image) { setLoaded({ path, url: ticket }); return; }
      const response = await fetch(ticket, { credentials: "omit", redirect: "error", signal: controller.signal });
      if (!response.ok) throw new Error("Could not load this image");
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setLoaded({ path, url: objectUrl });
    })().catch(() => undefined);
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, image, media]);
  return protectedResource(path) ? (loaded?.path === path ? loaded.url : null) : path;
}

export function ResourceDownload({ href, children, ...props }: ComponentProps<"a">) {
  const [failed, setFailed] = useState(false);
  if (!href || !protectedResource(href)) return <a href={href} {...props}>{children}</a>;
  return <button type="button" className={props.className} aria-label={props["aria-label"]} title={props.title} onClick={() => {
    setFailed(false);
    void ticketUrl(href).then((url) => {
      const link = document.createElement("a");
      link.href = url;
      link.download = typeof props.download === "string" ? props.download : "";
      link.click();
    }).catch(() => setFailed(true));
  }}>{children}{failed && <span role="alert">파일을 다운로드할 수 없습니다.</span>}</button>;
}
