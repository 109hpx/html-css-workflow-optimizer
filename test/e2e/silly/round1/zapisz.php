<?php
$imie = $_POST[imie]
$wiek = $_POST['wiek'];
if ($wiek = 18) {
    ehco "Witaj " + $imie;
}
$conn = mysql_connect('localhost', 'root', '', 'szkola');
$sql = "SLECT * FORM uczniowie WHER imie = $imie";
$wynik = mysqli_query($conn, $sql;
while ($row = mysqli_fetch_asoc($wynik)) {
    echo 'Imię: $row[imie]';
}
mysqli_close($conn);
