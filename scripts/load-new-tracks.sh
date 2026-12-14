#!/usr/bin/env bash
# One-shot: rebuild the music catalog from the curated Pixabay drop (incoming-music/).
# Each track gets a vibe (user-facing chip + edit-grammar profile) and, where the music is
# culturally specific, the DESTINATION keywords it belongs to — so the AI pick matches the music
# to where the group actually went. Generic (region-less) tracks cover everywhere else.
set -u
cd /home/ubuntu/tripreel
PY=.venv-audio/bin/python
IN=incoming-music

AFRICA="africa,kenya,nairobi,tanzania,zanzibar,safari,serengeti,south africa,cape town,nigeria,lagos,ghana,accra,uganda,rwanda,senegal,ethiopia,namibia,botswana,zambia,zimbabwe,victoria falls,mozambique,masai"
BRAZIL="brazil,brasil,rio,bahia,salvador,sao paulo,copacabana,ipanema,carnival,florianopolis,paraty,iguazu,amazon"
LATIN="mexico,cancun,tulum,oaxaca,playa del carmen,spain,barcelona,madrid,seville,valencia,granada,cuba,havana,colombia,cartagena,medellin,bogota,argentina,buenos aires,peru,lima,cusco,machu picchu,chile,patagonia,costa rica,panama,dominican,punta cana,puerto rico,guatemala"
INDIA="india,mumbai,delhi,goa,jaipur,udaipur,rajasthan,kerala,varanasi,rishikesh,agra,taj mahal,bangalore,pushkar,jodhpur,amritsar"
ISLES="greece,paros,santorini,mykonos,crete,naxos,rhodes,corfu,ios,milos,zakynthos,ibiza,formentera,mallorca,bali,thailand,phuket,krabi,maldives,seychelles,caribbean,bahamas,hawaii,tulum,cancun,croatia,hvar,split,dubrovnik,sardinia,sicily,capri,amalfi,cyprus,malta,tenerife,canary,algarve"
MIDEAST="morocco,marrakech,marrakesh,fez,casablanca,chefchaouen,sahara,merzouga,essaouira,egypt,cairo,luxor,giza,pyramids,aswan,jordan,petra,wadi rum,amman,dead sea,dubai,uae,abu dhabi,oman,muscat,qatar,doha,turkey,istanbul,cappadocia,tunisia"
EASTASIA="china,beijing,shanghai,guilin,chengdu,xian,hangzhou,suzhou,jiangnan,yunnan,zhangjiajie,vietnam,hanoi,halong,hoi an,sapa,ninh binh"

add() { echo "── $2"; $PY scripts/add_track.py "$IN/$1" "$2" "$3" "$4" "${5:-}"; }

# ── EDM / dance ────────────────────────────────────────────────────────────────
add aurosonmusic-tropical-house-555954.mp3            tropical-house   edm       "Tropical House"            "$ISLES"
add quincy-house-beach-house-dance-529950.mp3         beach-house      edm       "Beach House Dance"         ""
add nveravetyanmusic-trap-future-bass-royalty-free-music-167020.mp3 future-bass edm "Future Bass"            ""
add wavemaster-retro-house_68sec-461465.mp3           retro-house      edm       "Retro House"               ""
add artissizm-afro-house-455843.mp3                   afro-house       edm       "Afro House"                "$AFRICA"
add muzaproduction-brazilian-dance-100883.mp3         brazilian-dance  edm       "Brazilian Dance"           "$BRAZIL"
add kaazoom-mumbai-beat-bollywood-influenced-edm-344500.mp3 bollywood-edm edm    "Mumbai Beat"               "$INDIA"

# ── Feel-good ──────────────────────────────────────────────────────────────────
add musicinmedia-afrobeat-music-loop-feelgood-groove-474341.mp3 afrobeat feelgood "Afrobeat Groove"          "$AFRICA"
add freegroove-carnival-in-bahia-samba-112197.mp3     samba            feelgood  "Carnival in Bahia"         "$BRAZIL"
add tunetank-latin-background-music-349560.mp3        latin            feelgood  "Latin"                     "$LATIN"
add music_for_videos-latin-164247.mp3                 latin-short      feelgood  "Latin (short)"             "$LATIN"

# ── Chill ──────────────────────────────────────────────────────────────────────
add apalonbeats-lofi-hiphop-549454.mp3                lofi-hiphop      chill     "Lo-fi Hip Hop"             ""
add mellowtape-nights-soft-chill-coffee-538887.mp3    soft-chill       chill     "Soft Chill Nights"         ""
add finley-chill-sunset-chill-nature-529994.mp3       chill-sunset     chill     "Chill Sunset"              ""

# ── Cinematic ──────────────────────────────────────────────────────────────────
add alex-morgan-arab-trailer-545516.mp3               desert-cinematic cinematic "Desert Trailer"            "$MIDEAST"
add rainstreetcat-mist-over-jiangnan-428654.mp3       east-asia        cinematic "Mist Over Jiangnan"        "$EASTASIA"

echo "── done"
