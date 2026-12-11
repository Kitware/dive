/**
 * Pages of the DIVE user guide that the interface links to for help.
 * The anchors follow the headings of docs/Query.md.
 */
export const DOCS_SITE = 'https://kitware.github.io/dive/';

const QUERY_PAGE = `${DOCS_SITE}Query/`;

export const QueryDocs = {
  page: QUERY_PAGE,
  searchByExample: `${QUERY_PAGE}#search-by-example`,
  annotationViewer: `${QUERY_PAGE}#searching-from-the-annotation-viewer`,
  textQueries: `${QUERY_PAGE}#text-queries`,
  web: `${QUERY_PAGE}#search-on-the-web`,
} as const;
