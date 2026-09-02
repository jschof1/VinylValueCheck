import './style.css'

const apiKey = import.meta.env.VITE_KEY?.trim()
const apiSecret = import.meta.env.VITE_SECRET?.trim()

const searchButton = document.getElementById('searchButton');
const songList = document.getElementById('songList');
const resultsTable = document.getElementById('resultsTable');
const tableHeaders = ['Song', 'Discogs Result', 'Lowest Price'];

/** Build URL with key/secret in query string (Discogs “Discogs Auth”). Avoids CORS preflight from custom Authorization/User-Agent headers in the browser. */
function discogsUrl(pathAndQuery: string): string {
  if (!apiKey || !apiSecret) {
    throw new Error('Discogs credentials missing')
  }
  const u = new URL(pathAndQuery, 'https://api.discogs.com')
  u.searchParams.set('key', apiKey)
  u.searchParams.set('secret', apiSecret)
  return u.toString()
}

function credentialsConfigured(): boolean {
  return (
    !!apiKey &&
    !!apiSecret &&
    apiKey !== 'undefined' &&
    apiSecret !== 'undefined'
  )
}

async function discogsGet<T>(pathAndQuery: string): Promise<{ ok: true; data: T } | { ok: false; status: number; message: string }> {
  let response: Response
  try {
    response = await fetch(discogsUrl(pathAndQuery))
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Network request failed'
    return { ok: false, status: 0, message }
  }

  const text = await response.text()
  let data: T & { message?: string }
  try {
    data = JSON.parse(text) as T & { message?: string }
  } catch {
    return {
      ok: false,
      status: response.status,
      message:
        response.status >= 400
          ? `Discogs returned a non-JSON response (HTTP ${response.status}). Try again in a moment.`
          : 'Discogs returned an unexpected response.',
    }
  }

  if (!response.ok) {
    const message =
      typeof data.message === 'string'
        ? data.message
        : `Discogs request failed (${response.status})`
    return { ok: false, status: response.status, message }
  }
  return { ok: true, data: data as T }
}

type SearchResponse = {
  results?: Array<{
    id?: number
    master_id?: number
    type?: string
    title?: string
  }>
  message?: string
}

type PriceResponse = {
  id: number | string
  lowest_price: string | number | null
  title?: string
  message?: string
}

async function searchDiscogs(query: string) {
  const q = encodeURIComponent(query)
  return discogsGet<SearchResponse>(`/database/search?q=${q}`)
}

async function getMasterInfo(masterId: string) {
  return discogsGet<PriceResponse>(`/masters/${masterId}`)
}

async function getReleaseInfo(releaseId: string) {
  return discogsGet<PriceResponse>(`/releases/${releaseId}`)
}

function createTableHeader() {
  const tableHeader = document.createElement('thead');
  const row = document.createElement('tr');
  for (const header of tableHeaders) {
    const cell = document.createElement('th');
    cell.textContent = header;
    row.appendChild(cell);
  }
  tableHeader.appendChild(row);
  return tableHeader;
}

function formatPrice(lowest: string | number | null | undefined): string {
  if (lowest == null || lowest === '') return 'No listed lowest price'
  const n = typeof lowest === 'number' ? lowest : Number(lowest)
  if (Number.isFinite(n)) return `$${n}`
  return String(lowest)
}

function createTableRow(
  song: string,
  discogsResult: {
    id: number | string
    lowest_price: string | number | null | undefined
    title?: string
    kind: 'master' | 'release'
  },
) {
  const row = document.createElement('tr');
  const songCell = document.createElement('td');
  songCell.textContent = song;
  const masterIdCell = document.createElement('td');
  masterIdCell.textContent = `${discogsResult.kind} ${discogsResult.id}${discogsResult.title ? ` - ${discogsResult.title}` : ''}`;
  const priceCell = document.createElement('td');
  priceCell.textContent = formatPrice(discogsResult.lowest_price);
  row.appendChild(songCell);
  row.appendChild(masterIdCell);
  row.appendChild(priceCell);
  return row;
}

function createMessageRow(song: string, message: string) {
  const row = document.createElement('tr')
  const songCell = document.createElement('td')
  songCell.textContent = song
  const messageCell = document.createElement('td')
  messageCell.colSpan = 2
  messageCell.textContent = message
  row.appendChild(songCell)
  row.appendChild(messageCell)
  return row
}

function clearTable() {
  if (resultsTable) {
    (resultsTable as HTMLTableElement).innerHTML = ''
  }
}

(searchButton as HTMLElement).addEventListener('click', async () => {
  clearTable();
  if (!credentialsConfigured()) {
    alert(
      'Discogs credentials are missing.\n\n' +
        'Copy .env.example to .env in the project root, then set VITE_KEY and VITE_SECRET ' +
        'to your Consumer Key and Consumer Secret from https://www.discogs.com/settings/developers\n\n' +
        'Restart the dev server after changing .env.'
    )
    return
  }

  const songs = (songList as HTMLInputElement).value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  const tableHeader = createTableHeader();
  if (resultsTable) {
    resultsTable.appendChild(tableHeader);
  }
  for (const song of songs) {
    const searchResult = await searchDiscogs(song);
    if (!searchResult.ok) {
      const row = createMessageRow(song, searchResult.message)
      if (resultsTable) resultsTable.appendChild(row)
      continue
    }
    const data = searchResult.data
    if (data.results && data.results.length > 0) {
      const hit =
        data.results.find((r) => r.master_id != null && r.master_id !== 0) ??
        data.results.find((r) => r.type === 'release' && r.id != null)
      const masterId = hit?.master_id
      const releaseId = hit?.type === 'release' ? hit.id : undefined
      if (masterId != null && masterId !== 0) {
        const masterResult = await getMasterInfo(String(masterId));
        if (!masterResult.ok) {
          const row = createMessageRow(song, masterResult.message)
          if (resultsTable) resultsTable.appendChild(row)
          continue
        }
        const masterInfo = masterResult.data
        const tableRow = createTableRow(song, {
          ...masterInfo,
          title: hit?.title,
          kind: 'master',
        });
        if (resultsTable) {
          resultsTable.appendChild(tableRow);
        }
      } else if (releaseId != null) {
        const releaseResult = await getReleaseInfo(String(releaseId));
        if (!releaseResult.ok) {
          const row = createMessageRow(song, releaseResult.message)
          if (resultsTable) resultsTable.appendChild(row)
          continue
        }
        const releaseInfo = releaseResult.data
        const tableRow = createTableRow(song, {
          ...releaseInfo,
          title: hit?.title,
          kind: 'release',
        });
        if (resultsTable) {
          resultsTable.appendChild(tableRow);
        }
      } else {
        const row = createMessageRow(song, 'No Discogs master or release found');
        if (resultsTable) {
          resultsTable.appendChild(row);
        }
      }
    } else {
      const row = createMessageRow(song, 'No results found');
      if (resultsTable) {
        resultsTable.appendChild(row);
      }
    }
  }
});
