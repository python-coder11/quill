import sanitize from 'sanitize-html';

const tags = [
  'a',
  'abbr',
  'b',
  'blockquote',
  'br',
  'caption',
  'code',
  'col',
  'colgroup',
  'dd',
  'div',
  'dl',
  'dt',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'li',
  'ol',
  'p',
  'pre',
  's',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
];

export function sanitizeEmailHtml(
  value: string,
  withImages: boolean,
  withInline = true,
) {
  return sanitize(value, {
    allowedTags: withImages || withInline ? [...tags, 'img'] : tags,
    allowedAttributes: {
      a: ['href', 'target', 'rel'],
      img: ['src', 'alt', 'width', 'height', 'referrerpolicy'],
      td: ['colspan', 'rowspan'],
      th: ['colspan', 'rowspan', 'scope'],
    },
    allowedSchemes: ['https', 'http', 'mailto'],
    allowedSchemesByTag: { img: ['https', 'cid'] },
    allowProtocolRelative: false,
    nonTextTags: [
      'script',
      'style',
      'textarea',
      'option',
      'template',
      'svg',
      'math',
      'iframe',
      'object',
    ],
    transformTags: {
      a: (_tag, attributes) => ({
        tagName: 'a',
        attribs: {
          href: /^(?:https?:\/\/|mailto:)/i.test(attributes.href ?? '')
            ? (attributes.href ?? '')
            : '',
          target: '_blank',
          rel: 'noopener noreferrer',
        },
      }),
      img: (_tag, attributes) => ({
        tagName: 'img',
        attribs: { ...attributes, referrerpolicy: 'no-referrer' },
      }),
    },
    exclusiveFilter: ({ tag, attribs }) =>
      tag === 'img' &&
      ((!(withImages && /^https:\/\//i.test(attribs.src ?? '')) &&
        !(withInline && /^cid:[\w.+@-]{1,254}$/i.test(attribs.src ?? ''))) ||
        [attribs.width, attribs.height].some(
          (value) => value !== undefined && parseFloat(value) <= 1,
        )),
  });
}
