import { useEffect, useState, type ImgHTMLAttributes, type ReactNode } from "react";
import { api } from "../api";

export function useArtifactUrl(source?: string): { url?: string; error?: string } {
  const [result, setResult] = useState<{ source?: string; url?: string; error?: string }>({});
  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void api.artifactBlob(source, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setResult({ source, url: objectUrl });
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ source, error: error instanceof Error ? error.message : String(error) });
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [source]);
  return result.source === source ? result : {};
}

export function ArtifactImage({ src, alt, ...props }: ImgHTMLAttributes<HTMLImageElement>) {
  const { url, error } = useArtifactUrl(src);
  if (error) return <span role="img" aria-label={alt} title={error}>Image unavailable</span>;
  return <img {...props} src={url} alt={alt} />;
}

export function ArtifactLink({ source, name, children }: { source?: string; name: string; children: ReactNode }) {
  const { url, error } = useArtifactUrl(source);
  return <a href={url} download={name} aria-disabled={!url} title={error} onClick={event => { if (!url) event.preventDefault(); }}>{children}</a>;
}
