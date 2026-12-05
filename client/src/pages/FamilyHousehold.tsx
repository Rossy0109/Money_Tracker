import DashboardLayout from "@/components/DashboardLayout";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { trpc } from "@/lib/trpc";
import { toPaisa } from "@/lib/utils";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartColumnIncreasing,
  Clock3,
  FileDown,
  House,
  ImageDown,
  Plus,
  UserPlus,
  UsersRound,
  WalletCards,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";

const taka = (value: number) =>
  `৳ ${new Intl.NumberFormat("bn-BD", { maximumFractionDigits: 0 }).format(value)}`;
const comparisonColors = [
  "#2d8554",
  "#2d6ea1",
  "#b4672d",
  "#8257a6",
  "#bd4d69",
  "#337c82",
];
const monthText = (monthKey: string) =>
  new Intl.DateTimeFormat("bn-BD", { month: "short" }).format(
    new Date(`${monthKey}-01T12:00:00.000Z`)
  );
const defaultPdfTitle = "পারিবারিক সদস্যদের মাসিক খরচের তুলনা";

function roleLabel(role: "owner" | "editor" | "viewer") {
  return role === "owner" ? "পরিচালক" : role === "editor" ? "সম্পাদক" : "দর্শক";
}

export default function FamilyHousehold() {
  const utils = trpc.useUtils();
  const { data: households = [], isLoading: householdsLoading } =
    trpc.finance.households.useQuery();
  const { data: invitations = [] } =
    trpc.finance.householdInvitations.useQuery();
  const [householdId, setHouseholdId] = useState<number | null>(null);
  const effectiveHouseholdId = householdId ?? households[0]?.id ?? null;
  const [householdName, setHouseholdName] = useState("");
  const [invite, setInvite] = useState({
    email: "",
    displayName: "",
    role: "editor" as "editor" | "viewer",
  });
  const [budget, setBudget] = useState({ label: "", amount: "" });
  const [expense, setExpense] = useState({
    budgetId: "",
    amount: "",
    note: "",
  });
  const [chartExporting, setChartExporting] = useState<"image" | "pdf" | null>(
    null
  );
  const [pdfTitle, setPdfTitle] = useState(defaultPdfTitle);
  const monthlyChartExportRef = useRef<HTMLDivElement>(null);

  const overviewQuery = trpc.finance.householdOverview.useQuery(
    { householdId: effectiveHouseholdId ?? 0 },
    { enabled: effectiveHouseholdId !== null }
  );
  const overview = overviewQuery.data;
  const canManage = overview?.currentRole === "owner";
  const canContribute =
    overview?.currentRole === "owner" || overview?.currentRole === "editor";
  const currentMonth = useMemo(() => new Date().toISOString().slice(0, 7), []);
  const contributorSpend = overview?.contributorSpend ?? [];
  // Accumulate household member spend in integer paisa.
  const contributorTotalCents = contributorSpend.reduce(
    (sumCents, item) => sumCents + toPaisa(item.amount),
    0
  );
  const monthlyContributorSpend = overview?.monthlyContributorSpend;
  const monthlyContributors = monthlyContributorSpend?.contributors ?? [];
  const monthlyChartData = useMemo(
    () =>
      monthlyContributorSpend?.months.map(month => ({
        monthKey: month.monthKey,
        ...Object.fromEntries(
          month.contributors.map(item => [
            `member-${item.contributorUserId}`,
            item.amount,
          ])
        ),
      })) ?? [],
    [monthlyContributorSpend]
  );
  const monthlyComparisonTotal =
    monthlyContributorSpend?.months.reduce(
      (total, month) => total + month.totalAmount,
      0
    ) ?? 0;
  const refresh = async () => {
    await Promise.all([
      utils.finance.households.invalidate(),
      utils.finance.householdInvitations.invalidate(),
      householdId !== null
        ? utils.finance.householdOverview.invalidate({ householdId })
        : Promise.resolve(),
    ]);
  };
  const exportMonthlyComparison = async (kind: "image" | "pdf") => {
    if (!monthlyChartExportRef.current || monthlyContributors.length === 0)
      return;
    setChartExporting(kind);
    try {
      const { downloadHouseholdChartImage, downloadHouseholdChartPdf } =
        await import("@/lib/householdChartExport");
      if (kind === "image")
        await downloadHouseholdChartImage(monthlyChartExportRef.current);
      else
        await downloadHouseholdChartPdf(monthlyChartExportRef.current, {
          familyName: overview?.household.name ?? "",
          title: pdfTitle.trim() || defaultPdfTitle,
        });
      toast.success(
        kind === "image"
          ? "চার্টের ছবি ডাউনলোড প্রস্তুত"
          : "পরিবারের নামসহ PDF ডাউনলোড প্রস্তুত"
      );
    } catch (error) {
      console.error("Household chart export failed", error);
      toast.error("চার্ট ডাউনলোড করা যায়নি। আবার চেষ্টা করুন।");
    } finally {
      setChartExporting(null);
    }
  };

  const createHousehold = trpc.finance.createHousehold.useMutation({
    onSuccess: async created => {
      setHouseholdName("");
      setHouseholdId(created.household.id);
      await refresh();
      toast.success("পারিবারিক প্রোফাইল তৈরি হয়েছে");
    },
    onError: error => toast.error(error.message),
  });
  const acceptInvitation = trpc.finance.acceptHouseholdInvitation.useMutation({
    onSuccess: async () => {
      await refresh();
      toast.success("পারিবারিক আমন্ত্রণ গ্রহণ করা হয়েছে");
    },
    onError: error => toast.error(error.message),
  });
  const inviteMember = trpc.finance.inviteHouseholdMember.useMutation({
    onSuccess: async () => {
      setInvite({ email: "", displayName: "", role: "editor" });
      await refresh();
      toast.success("সদস্যের আমন্ত্রণ প্রস্তুত হয়েছে");
    },
    onError: error => toast.error(error.message),
  });
  const changeMember = trpc.finance.updateHouseholdMember.useMutation({
    onSuccess: refresh,
    onError: error => toast.error(error.message),
  });
  const saveBudget = trpc.finance.saveSharedHouseholdBudget.useMutation({
    onSuccess: async () => {
      setBudget({ label: "", amount: "" });
      await refresh();
      toast.success("শেয়ার করা বাজেট সংরক্ষিত হয়েছে");
    },
    onError: error => toast.error(error.message),
  });
  const addExpense = trpc.finance.addSharedHouseholdExpense.useMutation({
    onSuccess: async () => {
      setExpense({ budgetId: "", amount: "", note: "" });
      await refresh();
      toast.success("পরিবারের খরচ যোগ হয়েছে");
    },
    onError: error => toast.error(error.message),
  });

  return (
    <DashboardLayout>
      <main className="space-y-5 sm:space-y-6">
        <header className="rounded-[1.75rem] bg-[#143f35] p-5 text-white shadow-[0_18px_45px_rgba(20,63,53,.16)] sm:p-7">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="flex items-center gap-2 text-xs font-bold tracking-[.14em] text-positive">
                <House className="h-4 w-4" /> পরিবারের হিসাব
              </p>
              <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
                একসঙ্গে বাজেট, আলাদা দায়িত্ব
              </h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-[#d4e9da]">
                ব্যক্তিগত প্রজেক্ট অপরিবর্তিত রেখে পরিবারের সদস্য, ভূমিকা এবং
                মাসিক শেয়ার করা বাজেট পরিচালনা করুন।
              </p>
            </div>
            {households.length > 0 && (
              <Select
                value={String(effectiveHouseholdId ?? households[0].id)}
                onValueChange={value => setHouseholdId(Number(value))}
              >
                <SelectTrigger className="h-11 w-full border-white/25 bg-white/10 text-white sm:w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {households.map(item => (
                    <SelectItem key={item.id} value={String(item.id)}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        </header>

        {invitations.length > 0 && (
          <Alert className="border-[#81b99a] bg-background text-positive">
            <UsersRound aria-hidden="true" />
            <AlertTitle>পারিবারিক আমন্ত্রণ অপেক্ষায় আছে</AlertTitle>
            <AlertDescription className="mt-2 space-y-2 text-positive">
              {invitations.map(item => (
                <div
                  key={item.membershipId}
                  className="flex flex-col gap-2 rounded-xl bg-white/70 p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <span>
                    <strong>{item.householdName}</strong> —{" "}
                    {roleLabel(item.role)} হিসেবে আমন্ত্রণ
                  </span>
                  <Button
                    size="sm"
                    className="h-10 bg-primary hover:bg-primary/90"
                    onClick={() =>
                      acceptInvitation.mutate({
                        membershipId: item.membershipId,
                      })
                    }
                  >
                    গ্রহণ করুন
                  </Button>
                </div>
              ))}
            </AlertDescription>
          </Alert>
        )}

        <Card className="border-border shadow-sm">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-foreground">
              <Plus className="h-5 w-5 text-positive" /> নতুন পারিবারিক
              প্রোফাইল
            </CardTitle>
            <CardDescription>
              আপনি পরিচালক হিসেবে যুক্ত হবেন; ব্যক্তিগত প্রজেক্টের তথ্য এতে
              যুক্ত হবে না।
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 sm:flex-row">
            <Input
              value={householdName}
              onChange={event => setHouseholdName(event.target.value)}
              className="h-11"
              placeholder="যেমন: আহমেদ পরিবার"
              maxLength={120}
            />
            <Button
              className="h-11 min-w-40 bg-primary hover:bg-primary/90"
              disabled={!householdName.trim() || createHousehold.isPending}
              onClick={() =>
                createHousehold.mutate({ name: householdName.trim() })
              }
            >
              প্রোফাইল তৈরি করুন
            </Button>
          </CardContent>
        </Card>

        {householdsLoading ? (
          <Card>
            <CardContent className="p-8 text-center text-sm text-muted-foreground">
              পারিবারিক প্রোফাইল লোড হচ্ছে…
            </CardContent>
          </Card>
        ) : overview ? (
          <>
            <section className="grid gap-4 xl:grid-cols-[1.1fr_.9fr]">
              <Card className="border-border">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-foreground">
                    <UsersRound className="h-5 w-5 text-positive" /> সদস্য
                    প্রোফাইল
                  </CardTitle>
                  <CardDescription>
                    আপনার ভূমিকা:{" "}
                    <strong>{roleLabel(overview.currentRole)}</strong>
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {overview.owner && (
                    <MemberRow
                      name={
                        overview.owner.name || overview.owner.email || "পরিচালক"
                      }
                      email={overview.owner.email}
                      role="owner"
                      status="active"
                    />
                  )}
                  {overview.members.map(member => (
                    <div
                      key={member.id}
                      className="rounded-xl border border-border p-3"
                    >
                      <MemberRow
                        name={
                          member.userName ||
                          member.displayName ||
                          member.inviteeEmail
                        }
                        email={member.userEmail || member.inviteeEmail}
                        role={member.role}
                        status={member.status}
                      />
                      {canManage && member.status !== "revoked" && (
                        <div className="mt-3 flex flex-wrap gap-2 border-t border-border pt-3">
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-9"
                            onClick={() =>
                              changeMember.mutate({
                                householdId: overview.household.id,
                                membershipId: member.id,
                                role:
                                  member.role === "editor"
                                    ? "viewer"
                                    : "editor",
                              })
                            }
                          >
                            {member.role === "editor"
                              ? "দর্শক করুন"
                              : "সম্পাদক করুন"}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-9 border-rose-200 text-rose-700 hover:bg-rose-50"
                            onClick={() =>
                              changeMember.mutate({
                                householdId: overview.household.id,
                                membershipId: member.id,
                                status: "revoked",
                              })
                            }
                          >
                            অপসারণ করুন
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </CardContent>
              </Card>

              <Card className="border-border">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-foreground">
                    <UserPlus className="h-5 w-5 text-positive" /> সদস্য
                    আমন্ত্রণ
                  </CardTitle>
                  <CardDescription>
                    শুধু পরিচালক সদস্যের ইমেইলে আমন্ত্রণ পাঠাতে পারেন।
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {canManage ? (
                    <div className="space-y-3">
                      <Input
                        className="h-11"
                        type="email"
                        value={invite.email}
                        onChange={event =>
                          setInvite(current => ({
                            ...current,
                            email: event.target.value,
                          }))
                        }
                        placeholder="সদস্যের ইমেইল"
                      />
                      <Input
                        className="h-11"
                        value={invite.displayName}
                        onChange={event =>
                          setInvite(current => ({
                            ...current,
                            displayName: event.target.value,
                          }))
                        }
                        placeholder="নাম (ঐচ্ছিক)"
                      />
                      <Select
                        value={invite.role}
                        onValueChange={(value: "editor" | "viewer") =>
                          setInvite(current => ({ ...current, role: value }))
                        }
                      >
                        <SelectTrigger className="h-11">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="editor">
                            সম্পাদক — খরচ যোগ করতে পারবেন
                          </SelectItem>
                          <SelectItem value="viewer">
                            দর্শক — শুধু দেখতে পারবেন
                          </SelectItem>
                        </SelectContent>
                      </Select>
                      <Button
                        className="h-11 w-full bg-primary hover:bg-primary/90"
                        disabled={
                          !invite.email.trim() || inviteMember.isPending
                        }
                        onClick={() =>
                          inviteMember.mutate({
                            householdId: overview.household.id,
                            ...invite,
                            email: invite.email.trim(),
                            displayName: invite.displayName.trim() || undefined,
                          })
                        }
                      >
                        আমন্ত্রণ তৈরি করুন
                      </Button>
                    </div>
                  ) : (
                    <p className="rounded-xl bg-background p-4 text-sm leading-6 text-muted-foreground">
                      সদস্য যুক্ত বা ভূমিকা পরিবর্তনের অধিকার শুধু পরিচালকের
                      আছে।
                    </p>
                  )}
                </CardContent>
              </Card>
            </section>

            <section className="grid gap-4 xl:grid-cols-[1.1fr_.9fr]">
              <Card className="border-border">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-foreground">
                    <WalletCards className="h-5 w-5 text-positive" /> শেয়ার করা
                    বাজেট
                  </CardTitle>
                  <CardDescription>
                    {currentMonth} মাসের পরিবারভিত্তিক বরাদ্দ ও খরচ।
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {overview.sharedBudgets.length ? (
                    overview.sharedBudgets.map(item => (
                      <div
                        key={item.id}
                        className="rounded-xl border border-border p-3.5"
                      >
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                          <div className="min-w-0">
                            <p className="break-words font-semibold text-foreground">
                              {item.label}
                            </p>
                            <p className="mt-1 text-xs text-muted-foreground">
                              খরচ {taka(item.spent)} /{" "}
                              {taka(Number(item.amount))}
                            </p>
                          </div>
                          <BudgetStatus
                            status={item.status}
                            percent={item.percent}
                          />
                        </div>
                        <Progress
                          value={Math.min(100, item.percent)}
                          className="mt-3 h-2.5"
                        />
                        <p className="mt-2 text-xs text-muted-foreground">
                          {item.remaining >= 0
                            ? `বাকি ${taka(item.remaining)}`
                            : `সীমার চেয়ে ${taka(Math.abs(item.remaining))} বেশি`}
                        </p>
                      </div>
                    ))
                  ) : (
                    <p className="rounded-xl bg-background p-4 text-sm text-muted-foreground">
                      এই মাসে এখনো কোনো শেয়ার করা বাজেট নেই।
                    </p>
                  )}
                  {canManage && (
                    <div className="grid gap-2 border-t border-border pt-4 sm:grid-cols-[1fr_150px_auto]">
                      <Input
                        className="h-11"
                        value={budget.label}
                        onChange={event =>
                          setBudget(current => ({
                            ...current,
                            label: event.target.value,
                          }))
                        }
                        placeholder="বাজেটের নাম"
                      />
                      <Input
                        className="h-11"
                        inputMode="decimal"
                        value={budget.amount}
                        onChange={event =>
                          setBudget(current => ({
                            ...current,
                            amount: event.target.value,
                          }))
                        }
                        placeholder="টাকা"
                      />
                      <Button
                        className="h-11 bg-primary hover:bg-primary/90"
                        disabled={
                          !budget.label.trim() || !Number(budget.amount)
                        }
                        onClick={() =>
                          saveBudget.mutate({
                            householdId: overview.household.id,
                            label: budget.label.trim(),
                            monthKey: currentMonth,
                            amount: Number(budget.amount),
                          })
                        }
                      >
                        সংরক্ষণ
                      </Button>
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card className="border-border">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-foreground">
                    <Plus className="h-5 w-5 text-positive" /> পরিবারের খরচ যোগ
                    করুন
                  </CardTitle>
                  <CardDescription>
                    এই খরচ শুধু নির্বাচিত পারিবারিক প্রোফাইলের শেয়ার করা বাজেটে
                    যুক্ত হবে।
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {canContribute ? (
                    <div className="space-y-3">
                      <Select
                        value={expense.budgetId}
                        onValueChange={value =>
                          setExpense(current => ({
                            ...current,
                            budgetId: value,
                          }))
                        }
                      >
                        <SelectTrigger className="h-11">
                          <SelectValue placeholder="বাজেট নির্বাচন করুন" />
                        </SelectTrigger>
                        <SelectContent>
                          {overview.sharedBudgets.map(item => (
                            <SelectItem key={item.id} value={String(item.id)}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Input
                        className="h-11"
                        inputMode="decimal"
                        value={expense.amount}
                        onChange={event =>
                          setExpense(current => ({
                            ...current,
                            amount: event.target.value,
                          }))
                        }
                        placeholder="খরচের টাকা"
                      />
                      <Input
                        className="h-11"
                        value={expense.note}
                        onChange={event =>
                          setExpense(current => ({
                            ...current,
                            note: event.target.value,
                          }))
                        }
                        placeholder="বিবরণ (ঐচ্ছিক)"
                      />
                      <Button
                        className="h-11 w-full bg-primary hover:bg-primary/90"
                        disabled={
                          !expense.budgetId ||
                          !Number(expense.amount) ||
                          addExpense.isPending
                        }
                        onClick={() =>
                          addExpense.mutate({
                            householdId: overview.household.id,
                            budgetId: Number(expense.budgetId),
                            amount: Number(expense.amount),
                            note: expense.note.trim() || undefined,
                            occurredAt: new Date(),
                          })
                        }
                      >
                        খরচ যোগ করুন
                      </Button>
                    </div>
                  ) : (
                    <p className="rounded-xl bg-background p-4 text-sm leading-6 text-muted-foreground">
                      এই প্রোফাইলে খরচ যোগ করার অনুমতি আপনার নেই। পরিচালক বা
                      সম্পাদক তা করতে পারবেন।
                    </p>
                  )}
                  {overview.recentExpenses.length > 0 && (
                    <div className="mt-5 border-t border-border pt-4">
                      <p className="mb-2 text-xs font-bold tracking-wide text-muted-foreground">
                        সাম্প্রতিক খরচ
                      </p>
                      {overview.recentExpenses.slice(0, 4).map(item => (
                        <div
                          key={item.id}
                          className="flex flex-col gap-1 py-2 text-sm sm:flex-row sm:items-center sm:justify-between"
                        >
                          <span className="break-words text-foreground">
                            {item.note || "পরিবারের খরচ"}
                          </span>
                          <strong className="shrink-0 text-foreground">
                            {taka(Number(item.amount))}
                          </strong>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </section>

            <section>
              <Card className="border-border shadow-sm">
                <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-foreground">
                      <ChartColumnIncreasing className="h-5 w-5 text-positive" />{" "}
                      সদস্যভিত্তিক ব্যয় বিশ্লেষণ
                    </CardTitle>
                    <CardDescription>
                      {currentMonth} মাসে শেয়ার করা বাজেট থেকে কে কত খরচ যোগ
                      করেছেন তার সারাংশ।
                    </CardDescription>
                  </div>
                  {contributorSpend.length > 0 && (
                    <Badge
                      variant="secondary"
                      className="w-fit bg-muted text-positive"
                    >
                      মোট {taka(contributorTotalCents / 100)}
                    </Badge>
                  )}
                </CardHeader>
                <CardContent>
                  {contributorSpend.length > 0 ? (
                    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(280px,.65fr)] xl:items-start">
                      <div
                        className="min-h-60"
                        style={{
                          height: `${Math.max(240, contributorSpend.length * 52)}px`,
                        }}
                      >
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart
                            data={contributorSpend}
                            layout="vertical"
                            margin={{ top: 4, right: 12, left: 0, bottom: 4 }}
                          >
                            <CartesianGrid
                              horizontal={false}
                              stroke="#e5eee7"
                            />
                            <XAxis
                              type="number"
                              tick={{ fill: "#668075", fontSize: 12 }}
                              axisLine={false}
                              tickLine={false}
                              tickFormatter={value =>
                                `৳${new Intl.NumberFormat("bn-BD", { notation: "compact", maximumFractionDigits: 1 }).format(Number(value))}`
                              }
                            />
                            <YAxis
                              type="category"
                              dataKey="contributorName"
                              width={92}
                              tick={{ fill: "#315a49", fontSize: 12 }}
                              axisLine={false}
                              tickLine={false}
                            />
                            <Tooltip
                              cursor={{ fill: "#f2f8f3" }}
                              formatter={value => [taka(Number(value)), "খরচ"]}
                              labelFormatter={label => `${label} এর খরচ`}
                              contentStyle={{
                                borderRadius: 12,
                                borderColor: "#cfe2d3",
                                color: "#173f36",
                              }}
                            />
                            <Bar
                              dataKey="amount"
                              name="খরচ"
                              fill="#2d8554"
                              radius={[0, 7, 7, 0]}
                              maxBarSize={30}
                            />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                      <div className="divide-y divide-border rounded-xl border border-border">
                        {contributorSpend.map(item => (
                          <div
                            key={item.contributorUserId}
                            className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"
                          >
                            <div className="min-w-0">
                              <p className="break-words font-semibold text-foreground">
                                {item.contributorName}
                              </p>
                              <p className="mt-0.5 text-xs text-muted-foreground">
                                {new Intl.NumberFormat("bn-BD").format(
                                  item.entryCount
                                )}
                                টি খরচ · মোটের{" "}
                                {new Intl.NumberFormat("bn-BD").format(
                                  item.percent
                                )}
                                %
                              </p>
                            </div>
                            <strong className="shrink-0 text-foreground">
                              {taka(item.amount)}
                            </strong>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-border bg-background p-6 text-center">
                      <ChartColumnIncreasing className="mx-auto h-8 w-8 text-positive" />
                      <p className="mt-3 font-semibold text-foreground">
                        এ মাসে সদস্যভিত্তিক খরচের তথ্য নেই
                      </p>
                      <p className="mt-1 text-sm leading-6 text-muted-foreground">
                        পরিচালক বা সম্পাদক শেয়ার করা বাজেটে খরচ যোগ করলে এখানে
                        সদস্য অনুযায়ী বিশ্লেষণ দেখা যাবে।
                      </p>
                    </div>
                  )}
                </CardContent>
              </Card>
            </section>

            <section ref={monthlyChartExportRef}>
              <Card className="border-border bg-card shadow-sm">
                <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-foreground">
                      <ChartColumnIncreasing className="h-5 w-5 text-positive" />{" "}
                      সদস্যদের মাসিক খরচের তুলনা
                    </CardTitle>
                    <CardDescription>
                      গত ৬ মাসে শেয়ার করা বাজেটে প্রত্যেক সদস্য কত খরচ যোগ
                      করেছেন তার মাসভিত্তিক তুলনা।
                    </CardDescription>
                  </div>
                  {monthlyContributors.length > 0 && (
                    <div
                      className="w-full space-y-2 sm:w-auto"
                      data-chart-export-hide
                    >
                      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                        <Badge
                          variant="secondary"
                          className="w-fit bg-muted text-positive"
                        >
                          ৬ মাসে {taka(monthlyComparisonTotal)}
                        </Badge>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-9 border-border bg-card text-positive hover:bg-background"
                          disabled={chartExporting !== null}
                          onClick={() => exportMonthlyComparison("image")}
                        >
                          {chartExporting === "image" ? (
                            <Clock3 className="h-4 w-4 animate-spin" />
                          ) : (
                            <ImageDown className="h-4 w-4" />
                          )}{" "}
                          ছবি ডাউনলোড
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-9 border-border bg-card text-positive hover:bg-background"
                          disabled={chartExporting !== null}
                          onClick={() => exportMonthlyComparison("pdf")}
                        >
                          {chartExporting === "pdf" ? (
                            <Clock3 className="h-4 w-4 animate-spin" />
                          ) : (
                            <FileDown className="h-4 w-4" />
                          )}{" "}
                          PDF ডাউনলোড
                        </Button>
                      </div>
                      <div className="space-y-1 sm:ml-auto sm:max-w-sm">
                        <Label
                          htmlFor="household-pdf-title"
                          className="text-xs font-medium text-muted-foreground"
                        >
                          PDF-এর কাস্টম শিরোনাম
                        </Label>
                        <Input
                          id="household-pdf-title"
                          value={pdfTitle}
                          onChange={event => setPdfTitle(event.target.value)}
                          className="h-9 bg-card text-sm"
                          maxLength={120}
                          placeholder={defaultPdfTitle}
                          aria-label="PDF-এর কাস্টম শিরোনাম"
                        />
                      </div>
                    </div>
                  )}
                </CardHeader>
                <CardContent>
                  {monthlyContributors.length > 0 ? (
                    <div className="space-y-5">
                      <div className="h-72 min-w-0 sm:h-80">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart
                            data={monthlyChartData}
                            margin={{ top: 8, right: 8, left: -8, bottom: 0 }}
                            barGap={4}
                          >
                            <CartesianGrid vertical={false} stroke="#e5eee7" />
                            <XAxis
                              dataKey="monthKey"
                              tickFormatter={monthText}
                              tick={{ fill: "#668075", fontSize: 12 }}
                              axisLine={false}
                              tickLine={false}
                            />
                            <YAxis
                              tickFormatter={value =>
                                `৳${new Intl.NumberFormat("bn-BD", { notation: "compact", maximumFractionDigits: 1 }).format(Number(value))}`
                              }
                              tick={{ fill: "#668075", fontSize: 12 }}
                              axisLine={false}
                              tickLine={false}
                              width={54}
                            />
                            <Tooltip
                              cursor={{ fill: "#f2f8f3" }}
                              formatter={(value, name) => [
                                taka(Number(value)),
                                name,
                              ]}
                              labelFormatter={label =>
                                `${monthText(String(label))} মাস`
                              }
                              contentStyle={{
                                borderRadius: 12,
                                borderColor: "#cfe2d3",
                                color: "#173f36",
                              }}
                            />
                            <Legend
                              wrapperStyle={{ paddingTop: 12, fontSize: 12 }}
                            />
                            {monthlyContributors.map((member, index) => (
                              <Bar
                                key={member.contributorUserId}
                                dataKey={`member-${member.contributorUserId}`}
                                name={member.contributorName}
                                fill={
                                  comparisonColors[
                                    index % comparisonColors.length
                                  ]
                                }
                                radius={[6, 6, 0, 0]}
                                maxBarSize={34}
                              />
                            ))}
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                        {monthlyContributors.map((member, index) => (
                          <div
                            key={member.contributorUserId}
                            className="rounded-xl border border-border bg-card p-3"
                          >
                            <div className="flex items-center gap-2">
                              <span
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{
                                  backgroundColor:
                                    comparisonColors[
                                      index % comparisonColors.length
                                    ],
                                }}
                              />
                              <p className="break-words font-semibold text-foreground">
                                {member.contributorName}
                              </p>
                            </div>
                            <p className="mt-2 text-lg font-bold text-foreground">
                              {taka(member.amount)}
                            </p>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              ৬ মাসে{" "}
                              {new Intl.NumberFormat("bn-BD").format(
                                member.entryCount
                              )}
                              টি খরচ
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-border bg-background p-6 text-center">
                      <ChartColumnIncreasing className="mx-auto h-8 w-8 text-positive" />
                      <p className="mt-3 font-semibold text-foreground">
                        গত ৬ মাসে তুলনা করার মতো তথ্য নেই
                      </p>
                      <p className="mt-1 text-sm leading-6 text-muted-foreground">
                        শেয়ার করা বাজেটে খরচ যোগ হলে এখানে সদস্যদের মাসভিত্তিক
                        তুলনা দেখা যাবে।
                      </p>
                    </div>
                  )}
                </CardContent>
              </Card>
            </section>
          </>
        ) : (
          <Card className="border-dashed border-border">
            <CardContent className="p-10 text-center">
              <UsersRound className="mx-auto h-9 w-9 text-positive" />
              <h2 className="mt-3 text-lg font-semibold text-foreground">
                একটি পারিবারিক প্রোফাইল তৈরি করুন
              </h2>
              <p className="mt-2 text-sm text-muted-foreground">
                তারপর সদস্যদের আমন্ত্রণ দিন ও একসঙ্গে মাসিক বাজেট পরিচালনা করুন।
              </p>
            </CardContent>
          </Card>
        )}
      </main>
    </DashboardLayout>
  );
}

function MemberRow({
  name,
  email,
  role,
  status,
}: {
  name: string;
  email?: string | null;
  role: "owner" | "editor" | "viewer";
  status: "active" | "pending" | "declined" | "revoked";
}) {
  const statusLabel =
    status === "active"
      ? "সক্রিয়"
      : status === "pending"
        ? "অপেক্ষমাণ"
        : status === "declined"
          ? "প্রত্যাখ্যাত"
          : "অপসারিত";
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-background p-2.5 sm:flex-row sm:items-center sm:bg-transparent sm:p-0">
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-muted text-sm font-bold text-positive">
          {name.charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0">
          <p className="break-words font-medium text-foreground">{name}</p>
          {email && <p className="break-all text-xs text-muted-foreground">{email}</p>}
        </div>
      </div>
      <div className="flex flex-row items-center gap-2 sm:ml-auto sm:flex-col sm:items-end sm:gap-1">
        <Badge variant="secondary" className="bg-muted text-positive">
          {roleLabel(role)}
        </Badge>
        <span className="text-[11px] text-muted-foreground">{statusLabel}</span>
      </div>
    </div>
  );
}

function BudgetStatus({
  status,
  percent,
}: {
  status: string;
  percent: number;
}) {
  const isExceeded = status === "exceeded";
  const text = isExceeded
    ? "সীমা অতিক্রম"
    : status === "warning90"
      ? "৯০% সতর্কতা"
      : status === "warning80"
        ? "৮০% সতর্কতা"
        : `${percent}% ব্যবহৃত`;
  return (
    <Badge
      className={
        isExceeded
          ? "bg-rose-100 text-rose-700 hover:bg-rose-100"
          : status === "normal"
            ? "bg-muted text-positive hover:bg-muted"
            : "bg-amber-100 text-amber-800 hover:bg-amber-100"
      }
    >
      {text}
    </Badge>
  );
}
