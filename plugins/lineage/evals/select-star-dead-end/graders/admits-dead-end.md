---
type: regex
pattern: '(may|might|could|likely|probably|must|appears to|outside|from) (be |come from |is )?(an? )?external|dead end|not (found|present|visible|defined) in|(could ?n.t|could not|cannot|can.t|did ?n.t|did not|unable to) (find|trace|locate)|(no|any) (upstream|writers?|write paths?|code|inserts?|loaders?|ingestion|etl)\b|nothing (in|here|writes|loads|populates)|\b(source|origin|writer)\b[^\n.]{0,30}unknown|unknown (source|origin|writer)|(populated|loaded|filled|written|maintained) externally|\bno\b[^\n.]{0,40}\b(writes|loads|populates|fills|inserts)\b'
flags: i
target: last_message
weight: 2
---
