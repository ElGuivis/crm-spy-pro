import { useState, useMemo, useRef, useEffect } from "react";
import { Input } from "@/components/ui/input";
import { useConversations, ConversationFilters, Conversation } from "@/hooks/useAtendimentos";
import { ConversationCard } from "./ConversationCard";
import { useTags } from "@/hooks/useTags";
import { Search, MessageSquare, X, Calendar, Tag } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { motion, AnimatePresence } from "framer-motion";
import { SkeletonConversation } from "@/components/common/SkeletonConversation";
import { ConversationStatusTabs } from "./ConversationStatusTabs";
import { ConversationFiltersPopover } from "./ConversationFiltersPopover";
import { PRIORITY_OPTIONS, EASE_STANDARD, type ConversationStatusKey } from "./conversation-filter-options";

interface ConversationListProps {
  inboxId: string | null;
  selectedConversationId: string | null;
  onSelectConversation: (id: string) => void;
}

export function ConversationList({ inboxId, selectedConversationId, onSelectConversation }: ConversationListProps) {
  const [search, setSearch] = useState('');
  const isMobile = useIsMobile();
  const [statusFilter, setStatusFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  // Entrada em sequência só na primeira carga; depois, conversa nova só esmaece (sem refazer a lista toda)
  const [entered, setEntered] = useState(false);

  const { tags } = useTags();

  const filters: ConversationFilters = {
    status: statusFilter,
    search: search || undefined,
    tagIds: selectedTagIds.length > 0 ? selectedTagIds : undefined,
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
  };

  const { conversations, isLoading } = useConversations(inboxId, filters);

  useEffect(() => {
    if (isLoading || entered) return;
    const t = setTimeout(() => setEntered(true), 400);
    return () => clearTimeout(t);
  }, [isLoading, entered]);

  // Keyboard shortcut: Ctrl+K to focus search
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const isBotConv = (c: Conversation) =>
    c.ai_enabled && !c.handoff_mode && c.bot_state_json?.stage !== 'ai' && c.status !== 'closed';

  const isAIConv = (c: Conversation) =>
    c.ai_enabled && !c.handoff_mode && c.bot_state_json?.stage === 'ai' && c.status !== 'closed';

  const isAutomationConv = (c: Conversation) =>
    c.source === 'automation' && c.status !== 'closed';

  const counts: Record<ConversationStatusKey, number> = {
    all: conversations.length,
    open: conversations.filter(c => c.status === 'open' && c.source !== 'automation').length,
    pending: conversations.filter(c => c.status === 'pending').length,
    bot: conversations.filter(isBotConv).length,
    ai: conversations.filter(isAIConv).length,
    automation: conversations.filter(isAutomationConv).length,
    closed: conversations.filter(c => c.status === 'closed').length,
  };

  const filteredConversations = useMemo(() => {
    let result = statusFilter === 'all'
      ? conversations
      : statusFilter === 'bot'
      ? conversations.filter(isBotConv)
      : statusFilter === 'ai'
      ? conversations.filter(isAIConv)
      : statusFilter === 'automation'
      ? conversations.filter(isAutomationConv)
      : statusFilter === 'open'
      ? conversations.filter(c => c.status === 'open' && c.source !== 'automation')
      : conversations.filter(c => c.status === statusFilter);

    // Priority filter
    if (priorityFilter !== 'all') {
      result = result.filter(c => c.priority === priorityFilter);
    }

    return result;
  }, [conversations, statusFilter, priorityFilter]);

  const activeFilterCount = 
    (priorityFilter !== 'all' ? 1 : 0) +
    (selectedTagIds.length > 0 ? 1 : 0) +
    (dateFrom || dateTo ? 1 : 0);

  const clearAllFilters = () => {
    setPriorityFilter('all');
    setSelectedTagIds([]);
    setDateFrom('');
    setDateTo('');
    setShowAdvancedFilters(false);
  };

  const toggleTag = (tagId: string) => {
    setSelectedTagIds(prev =>
      prev.includes(tagId) ? prev.filter(id => id !== tagId) : [...prev, tagId]
    );
  };

  return (
    <div className="flex flex-col h-full">
      {/* Search */}
      <div className="p-2.5 border-b space-y-2">
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Input
            ref={searchInputRef}
            placeholder={isMobile ? "Buscar conversa" : "Buscar nome, telefone, mensagem… (Ctrl+K)"}
            aria-label="Buscar conversa"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 pr-16 h-10 md:h-9 text-base md:text-sm"
          />
          <div className="absolute right-1 top-1 flex items-center gap-0.5">
            {search && (
              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setSearch('')} aria-label="Limpar busca">
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            )}
            <ConversationFiltersPopover
              open={showAdvancedFilters}
              onOpenChange={setShowAdvancedFilters}
              activeCount={activeFilterCount}
              priority={priorityFilter}
              onPriority={setPriorityFilter}
              tags={tags}
              selectedTagIds={selectedTagIds}
              onToggleTag={toggleTag}
              dateFrom={dateFrom}
              dateTo={dateTo}
              onDateFrom={setDateFrom}
              onDateTo={setDateTo}
              onClear={clearAllFilters}
            />
          </div>
        </div>
      </div>

      <ConversationStatusTabs value={statusFilter} onChange={setStatusFilter} counts={counts} />

      {/* Active filter chips */}
      <AnimatePresence>
        {activeFilterCount > 0 && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: EASE_STANDARD }}
            className="border-b px-2 overflow-hidden"
          >
            <div className="flex items-center gap-1 py-1.5 flex-wrap">
              {priorityFilter !== 'all' && (
                <Badge variant="secondary" className="text-[10px] h-5 gap-1 cursor-pointer hover:bg-destructive/10" onClick={() => setPriorityFilter('all')}>
                  Prioridade: {PRIORITY_OPTIONS.find(p => p.key === priorityFilter)?.label}
                  <X className="h-2.5 w-2.5" />
                </Badge>
              )}
              {selectedTagIds.length > 0 && (
                <Badge variant="secondary" className="text-[10px] h-5 gap-1 cursor-pointer hover:bg-destructive/10" onClick={() => setSelectedTagIds([])}>
                  <Tag className="h-2.5 w-2.5" />
                  {selectedTagIds.length} tag{selectedTagIds.length > 1 ? 's' : ''}
                  <X className="h-2.5 w-2.5" />
                </Badge>
              )}
              {(dateFrom || dateTo) && (
                <Badge variant="secondary" className="text-[10px] h-5 gap-1 cursor-pointer hover:bg-destructive/10" onClick={() => { setDateFrom(''); setDateTo(''); }}>
                  <Calendar className="h-2.5 w-2.5" />
                  {dateFrom || '...'} → {dateTo || '...'}
                  <X className="h-2.5 w-2.5" />
                </Badge>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* List */}
      <ScrollArea className="flex-1 [&>[data-radix-scroll-area-viewport]>div]:!block">
        <div className="p-1.5 space-y-0.5">
          {isLoading ? (
            <SkeletonConversation count={6} />
          ) : filteredConversations.length === 0 ? (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              className="text-center py-8 text-muted-foreground"
            >
              <MessageSquare className="h-8 w-8 mx-auto mb-2 opacity-30" />
              <p className="text-sm">
                {search ? `Nenhum resultado para "${search}"` : 'Nenhuma conversa encontrada'}
              </p>
              {(search || activeFilterCount > 0) && (
                <Button variant="ghost" size="sm" className="mt-2 text-xs" onClick={() => { setSearch(''); clearAllFilters(); }}>
                  Limpar busca e filtros
                </Button>
              )}
            </motion.div>
          ) : (
            filteredConversations.map((conv, index) => (
              <motion.div
                key={conv.id}
                initial={entered ? { opacity: 0 } : { opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={entered ? { duration: 0.16 } : { delay: Math.min(index, 5) * 0.035, duration: 0.2, ease: EASE_STANDARD }}
              >
                <ConversationCard
                  conversation={conv}
                  isSelected={conv.id === selectedConversationId}
                  onClick={() => onSelectConversation(conv.id)}
                />
              </motion.div>
            ))
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
