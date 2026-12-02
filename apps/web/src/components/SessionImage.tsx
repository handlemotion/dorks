import { useEffect, useRef, useState, type ComponentPropsWithRef } from 'react'
import { phoneImageFetch } from '../phone/transport'

type ImageProps = ComponentPropsWithRef<'img'>

/** The same image on desktop and phone. WKWebView asks the signed-in native host for protected workspace images. */
export function SessionImage({ src, ...props }: ImageProps) {
  const bridge = typeof src === 'string' ? phoneImageFetch(src) : undefined
  return bridge && typeof src === 'string' ? <HostedImage {...props} src={src} bridge={bridge} /> : <img {...props} src={src} />
}

function HostedImage({ src, bridge, ref, ...props }: ImageProps & { src: string; bridge: typeof fetch }) {
  const element = useRef<HTMLImageElement | null>(null)
  const [image, setImage] = useState<{ src: string; url: string }>()
  useEffect(() => {
    const node = element.current
    if (!node) return
    const abort = new AbortController()
    let objectUrl: string | undefined
    const fetchImage = async () => {
      try {
        const res = await bridge(src, { signal: abort.signal })
        if (!res.ok) throw new Error('Image request failed')
        const blob = await res.blob()
        if (abort.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setImage({ src, url: objectUrl })
      } catch {
        // Use the ordinary image error path if the workspace cannot serve the image.
        if (!abort.signal.aborted) setImage({ src, url: src })
      }
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        observer.disconnect()
        void fetchImage()
      },
      { rootMargin: '320px' },
    )
    observer.observe(node)
    return () => {
      observer.disconnect()
      abort.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [bridge, src])
  return (
    <img
      {...props}
      src={image?.src === src ? image.url : undefined}
      ref={(node) => {
        element.current = node
        if (typeof ref === 'function') return ref(node)
        if (ref) ref.current = node
      }}
    />
  )
}
