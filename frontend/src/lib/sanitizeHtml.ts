const allowedUrl = (value: string, allowMailto = false) => {
  try {
    const url = new URL(value, window.location.origin);
    return ["http:", "https:", ...(allowMailto ? ["mailto:"] : [])].includes(url.protocol)
      || value.startsWith("/")
      || value.startsWith("#");
  } catch {
    return false;
  }
};

export function sanitizeHtml(html: string) {
  if (typeof DOMParser === "undefined") return "";
  const document = new DOMParser().parseFromString(html, "text/html");
  document.querySelectorAll("script,style,iframe,object,embed,link,meta,base,form,input,button,textarea,select,option,svg,math")
    .forEach((element) => element.remove());

  document.querySelectorAll("*").forEach((element) => {
    Array.from(element.attributes).forEach((attribute) => {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim();
      if (name.startsWith("on") || name === "srcdoc") element.removeAttribute(attribute.name);
      else if (name === "href" && !allowedUrl(value, true)) element.removeAttribute(attribute.name);
      else if (name === "src" && !allowedUrl(value)) element.removeAttribute(attribute.name);
      else if (name === "style") {
        const alignment = value.match(/text-align\s*:\s*(left|center|right|justify)\s*;?/i);
        if (alignment) element.setAttribute("style", `text-align: ${alignment[1]};`);
        else element.removeAttribute(attribute.name);
      } else if (name === "target" && element.tagName.toLowerCase() !== "a") element.removeAttribute(attribute.name);
    });
    if (element.tagName.toLowerCase() === "a" && element.getAttribute("target") === "_blank") {
      element.setAttribute("rel", "noopener noreferrer");
    }
  });
  return document.body.innerHTML;
}
