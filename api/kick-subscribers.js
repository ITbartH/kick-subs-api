// api/kick-subscribers.js - Vercel Serverless Function
const https = require('https');

// Cache w pamięci (resetuje się przy każdym cold start)
let cache = new Map();
const CACHE_DURATION = 60 * 1000; // 60 sekund

/**
 * Główna funkcja serverless dla Vercel
 */
module.exports = async (req, res) => {
    // Obsługa CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    
    // Preflight request
    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }
    
    // Tylko GET requests
    if (req.method !== 'GET') {
        return res.status(405).json({
            success: false,
            error: 'Metoda nie dozwolona. Użyj GET.'
        });
    }
    
    const { channel, force } = req.query;
    
    // Walidacja parametrów
    if (!channel || typeof channel !== 'string' || channel.trim().length === 0) {
        return res.status(400).json({
            success: false,
            error: 'Parametr "channel" jest wymagany i musi być niepustym stringiem.'
        });
    }
    
    const channelName = channel.trim().toLowerCase();
    const forceRefresh = force === 'true';
    const cacheKey = `kick_subs_${channelName}`;
    
    try {
        // Sprawdź cache (jeśli nie wymuszamy odświeżenia)
        if (!forceRefresh && cache.has(cacheKey)) {
            const cachedData = cache.get(cacheKey);
            const isExpired = Date.now() - cachedData.timestamp > CACHE_DURATION;
            
            if (!isExpired) {
                console.log(`✅ Cache hit dla kanału: ${channelName}`);
                return res.status(200).json({
                    success: true,
                    subscribers: cachedData.subscribers,
                    channel: channelName,
                    cached: true,
                    timestamp: new Date().toISOString()
                });
            } else {
                // Usuń wygasły cache
                cache.delete(cacheKey);
            }
        }
        
        console.log(`📡 Pobieranie świeżych danych dla kanału: ${channelName}`);
        
        // Spróbuj najpierw oficjalnego API
        let subscribers = await tryOfficialAPI(channelName);
        
        // Jeśli API nie zadziała, użyj scrapera
        if (subscribers === null) {
            console.log('⚠️ API nie działa, próbuję scraper...');
            subscribers = await tryWebScraping(channelName);
        }
        
        if (subscribers === null) {
            throw new Error('Nie udało się pobrać danych z żadnego źródła');
        }
        
        // Zapisz w cache
        cache.set(cacheKey, {
            subscribers,
            timestamp: Date.now()
        });
        
        // Czyść stary cache (max 100 wpisów)
        if (cache.size > 100) {
            const firstKey = cache.keys().next().value;
            cache.delete(firstKey);
        }
        
        console.log(`✅ Pobrano ${subscribers} subskrypcji dla ${channelName}`);
        
        return res.status(200).json({
            success: true,
            subscribers,
            channel: channelName,
            cached: false,
            timestamp: new Date().toISOString()
        });
        
    } catch (error) {
        console.error(`❌ Błąd dla kanału ${channelName}:`, error.message);
        
        return res.status(500).json({
            success: false,
            error: error.message,
            channel: channelName,
            timestamp: new Date().toISOString()
        });
    }
};

/**
 * Próba pobrania danych z oficjalnego API Kick
 */
async function tryOfficialAPI(channelName) {
    return new Promise((resolve) => {
        // Oficjalne API Kick - endpoint publiczny
        const apiUrl = `https://kick.com/api/v2/channels/${channelName}`;
        
        const request = https.get(apiUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Accept': 'application/json',
                'Accept-Language': 'en-US,en;q=0.9',
                'Cache-Control': 'no-cache'
            },
            timeout: 10000
        }, (response) => {
            let data = '';
            
            response.on('data', (chunk) => {
                data += chunk;
            });
            
            response.on('end', () => {
                try {
                    if (response.statusCode !== 200) {
                        console.log(`API returned status ${response.statusCode}`);
                        return resolve(null);
                    }
                    
                    const jsonData = JSON.parse(data);
                    
                    // Sprawdź różne możliwe pola dla liczby subskrypcji
                    const subscribers = jsonData.followers_count || 
                                      jsonData.subscriber_count || 
                                      jsonData.followersCount || 
                                      jsonData.subscribersCount ||
                                      0;
                    
                    if (typeof subscribers === 'number' && subscribers >= 0) {
                        console.log(`✅ API success: ${subscribers} subskrypcji`);
                        resolve(subscribers);
                    } else {
                        console.log('API nie zwróciło poprawnej liczby subskrypcji');
                        resolve(null);
                    }
                    
                } catch (parseError) {
                    console.log('Błąd parsowania odpowiedzi API:', parseError.message);
                    resolve(null);
                }
            });
        });
        
        request.on('error', (error) => {
            console.log('Błąd żądania API:', error.message);
            resolve(null);
        });
        
        request.on('timeout', () => {
            console.log('Timeout żądania API');
            request.destroy();
            resolve(null);
        });
    });
}

/**
 * Scraping strony Kick jako fallback
 */
async function tryWebScraping(channelName) {
    return new Promise((resolve) => {
        const pageUrl = `https://kick.com/${channelName}`;
        
        const request = https.get(pageUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
                'Accept-Language': 'en-US,en;q=0.5',
                'Accept-Encoding': 'identity', // Wyłącz kompresję dla prostoty
                'Cache-Control': 'no-cache'
            },
            timeout: 15000
        }, (response) => {
            let html = '';
            
            response.on('data', (chunk) => {
                html += chunk.toString();
            });
            
            response.on('end', () => {
                try {
                    if (response.statusCode !== 200) {
                        console.log(`Scraper returned status ${response.statusCode}`);
                        return resolve(null);
                    }
                    
                    // Różne wzorce do wyszukiwania liczby subskrypcji
                    const patterns = [
                        /followers["\s]*:[\s]*(\d+)/i,
                        /subscriber[s]?["\s]*:[\s]*(\d+)/i,
                        /"followersCount"[\s]*:[\s]*(\d+)/i,
                        /"followers_count"[\s]*:[\s]*(\d+)/i,
                        /(\d+)\s*followers/i,
                        /(\d+)\s*subscribers/i,
                        // Wzorce dla JSON-LD lub innych struktur
                        /"follower"[^}]*"count"[\s]*:[\s]*(\d+)/i,
                        /data-followers=["'](\d+)["']/i
                    ];
                    
                    for (const pattern of patterns) {
                        const match = html.match(pattern);
                        if (match && match[1]) {
                            const count = parseInt(match[1], 10);
                            if (!isNaN(count) && count >= 0) {
                                console.log(`✅ Scraper success: ${count} subskrypcji (pattern: ${pattern})`);
                                return resolve(count);
                            }
                        }
                    }
                    
                    console.log('Scraper nie znalazł liczby subskrypcji w HTML');
                    
                    // Debug: zapisz fragment HTML dla analizy (tylko w development)
                    if (process.env.NODE_ENV === 'development') {
                        console.log('HTML fragment:', html.substring(0, 1000));
                    }
                    
                    resolve(null);
                    
                } catch (error) {
                    console.log('Błąd scrapingu:', error.message);
                    resolve(null);
                }
            });
        });
        
        request.on('error', (error) => {
            console.log('Błąd żądania scraper:', error.message);
            resolve(null);
        });
        
        request.on('timeout', () => {
            console.log('Timeout żądania scraper');
            request.destroy();
            resolve(null);
        });
    });
}
